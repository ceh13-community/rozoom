//! When the web content process of a window dies, the window keeps showing its last frame
//! and nothing on it works any more. On Linux WebKitGTK reports the death with a reason;
//! write that reason to the log and reload the window, so the person gets a working page
//! back and the next report says why it happened.
//!
//! A page that kills its renderer every time it loads would reload forever, so reloads
//! stop after `MAX_RELOADS` deaths within `RELOAD_WINDOW`; the log still gets every death.

use std::time::{Duration, Instant};

pub const MAX_RELOADS: usize = 3;
pub const RELOAD_WINDOW: Duration = Duration::from_secs(120);

/// Keeps the times of recent renderer deaths and says whether one more may reload.
#[derive(Default)]
pub struct ReloadBudget {
    deaths: Vec<Instant>,
}

impl ReloadBudget {
    /// Records a death at `now` and returns true while the window may still reload.
    pub fn record_death(&mut self, now: Instant) -> bool {
        self.deaths
            .retain(|at| now.saturating_duration_since(*at) < RELOAD_WINDOW);
        self.deaths.push(now);
        self.deaths.len() <= MAX_RELOADS
    }
}

#[cfg(target_os = "linux")]
fn reason_text(reason: webkit2gtk::WebProcessTerminationReason) -> String {
    use webkit2gtk::WebProcessTerminationReason as Reason;
    match reason {
        Reason::Crashed => "crashed".to_string(),
        Reason::ExceededMemoryLimit => "exceeded the memory limit".to_string(),
        Reason::TerminatedByApi => "terminated by the app".to_string(),
        other => format!("unknown reason {other:?}"),
    }
}

/// Watches every window the app has at setup time.
#[cfg(target_os = "linux")]
pub fn watch_windows<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    use std::cell::RefCell;
    use std::rc::Rc;
    use tauri::Manager;
    use webkit2gtk::WebViewExt;

    for (label, window) in app.webview_windows() {
        let watched = label.clone();
        let result = window.with_webview(move |raw| {
            let webview: webkit2gtk::WebView = raw.inner();
            let budget = Rc::new(RefCell::new(ReloadBudget::default()));
            let label = watched.clone();
            webview.connect_web_process_terminated(move |view, reason| {
                let reason = reason_text(reason);
                if budget.borrow_mut().record_death(Instant::now()) {
                    log::error!(
                        "Window {label}: web content process {reason}; reloading the window"
                    );
                    view.reload();
                } else {
                    log::error!(
                        "Window {label}: web content process {reason}; not reloading, \
                         it died more than {MAX_RELOADS} times in {}s",
                        RELOAD_WINDOW.as_secs()
                    );
                }
            });
        });
        if let Err(e) = result {
            log::warn!("Window {label}: renderer watch not installed: {e}");
        }
    }
}

#[cfg(not(target_os = "linux"))]
pub fn watch_windows<R: tauri::Runtime>(_app: &tauri::AppHandle<R>) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reloads_up_to_the_limit_then_stops() {
        let mut budget = ReloadBudget::default();
        let start = Instant::now();
        for i in 0..MAX_RELOADS {
            assert!(budget.record_death(start + Duration::from_secs(i as u64)));
        }
        assert!(!budget.record_death(start + Duration::from_secs(10)));
    }

    #[test]
    fn old_deaths_no_longer_count() {
        let mut budget = ReloadBudget::default();
        let start = Instant::now();
        for i in 0..MAX_RELOADS {
            assert!(budget.record_death(start + Duration::from_secs(i as u64)));
        }
        let later = start + RELOAD_WINDOW + Duration::from_secs(MAX_RELOADS as u64);
        assert!(budget.record_death(later));
    }

    #[test]
    fn a_single_death_reloads() {
        assert!(ReloadBudget::default().record_death(Instant::now()));
    }
}
