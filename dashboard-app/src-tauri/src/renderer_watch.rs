//! When the web content process of a window dies, the window keeps showing its last frame
//! and nothing on it works any more. On Linux WebKitGTK reports the death with a reason;
//! write that reason to the log and reload the window, so the person gets a working page
//! back and the next report says why it happened.
//!
//! The dead page may have started long-running processes (kubectl port-forward, exec,
//! watches, log streams). A reloaded page cannot see or stop them, and a page that stays
//! frozen cannot either, so they are stopped first.
//!
//! A page that kills its renderer every time it loads would reload forever, so reloads
//! stop after `MAX_RELOADS` deaths within `RELOAD_WINDOW`; the log still gets every death.
#![cfg_attr(not(target_os = "linux"), allow(dead_code))]

use std::collections::HashSet;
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

/// Parent pid from the text of /proc/<pid>/stat; the name in brackets may hold spaces.
fn parent_from_stat(stat: &str) -> Option<u32> {
    let rest = &stat[stat.rfind(')')? + 1..];
    rest.split_whitespace().nth(1)?.parse().ok()
}

/// `roots` and every process below them, given (pid, parent pid) pairs.
fn with_descendants(roots: &[u32], parents: &[(u32, u32)]) -> Vec<u32> {
    let mut found: Vec<u32> = roots.to_vec();
    let mut seen: HashSet<u32> = roots.iter().copied().collect();
    let mut index = 0;
    while index < found.len() {
        let parent = found[index];
        for (pid, _) in parents.iter().filter(|(_, ppid)| *ppid == parent) {
            if seen.insert(*pid) {
                found.push(*pid);
            }
        }
        index += 1;
    }
    found
}

/// Kills the processes the page started: the app's children and everything below them,
/// except WebKit's own processes and copies of the app. Returns how many were killed.
#[cfg(target_os = "linux")]
fn stop_page_processes() -> usize {
    use std::fs;
    let own = std::process::id();
    let own_exe = std::env::current_exe().ok();
    let parents: Vec<(u32, u32)> = fs::read_dir("/proc")
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| entry.file_name().to_str()?.parse::<u32>().ok())
        .filter_map(|pid| {
            let stat = fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
            Some((pid, parent_from_stat(&stat)?))
        })
        .collect();
    let roots: Vec<u32> = parents
        .iter()
        .filter(|(_, ppid)| *ppid == own)
        .map(|(pid, _)| *pid)
        .filter(|pid| {
            let name = fs::read_to_string(format!("/proc/{pid}/comm")).unwrap_or_default();
            let exe = fs::read_link(format!("/proc/{pid}/exe")).ok();
            !name.starts_with("WebKit") && (exe.is_none() || exe != own_exe)
        })
        .collect();
    let targets = with_descendants(&roots, &parents);
    if !targets.is_empty() {
        let _ = std::process::Command::new("kill")
            .arg("-KILL")
            .args(targets.iter().map(u32::to_string))
            .status();
    }
    targets.len()
}

/// Watches the windows the app has at setup time (the main window).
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
                let stopped = stop_page_processes();
                if budget.borrow_mut().record_death(Instant::now()) {
                    log::error!(
                        "Window {label}: web content process ended ({reason:?}); stopped \
                         {stopped} processes it started; reloading the window"
                    );
                    view.reload();
                } else {
                    log::error!(
                        "Window {label}: web content process ended ({reason:?}); stopped \
                         {stopped} processes it started; not reloading, it died more than \
                         {MAX_RELOADS} times in {}s",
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

    #[test]
    fn reads_the_parent_even_with_spaces_and_brackets_in_the_name() {
        assert_eq!(
            parent_from_stat("4242 (kube ctl) S 100 4242 4242 0"),
            Some(100)
        );
        assert_eq!(parent_from_stat("7 (a) b) R 1 7 7"), Some(1));
        assert_eq!(parent_from_stat("garbage"), None);
    }

    #[test]
    fn takes_children_of_children_but_not_siblings() {
        // 10 is a sidecar, 11 and 12 run below it; 20 belongs to someone else.
        let parents = [(10, 1), (11, 10), (12, 11), (20, 1), (21, 20)];
        let mut found = with_descendants(&[10], &parents);
        found.sort_unstable();
        assert_eq!(found, vec![10, 11, 12]);
        assert!(with_descendants(&[], &parents).is_empty());
    }
}
