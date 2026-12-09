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

/// State letter and parent pid from the text of /proc/<pid>/stat; the name in brackets may
/// hold spaces.
fn state_and_parent_from_stat(stat: &str) -> Option<(char, u32)> {
    let mut rest = stat[stat.rfind(')')? + 1..].split_whitespace();
    let state = rest.next()?.chars().next()?;
    Some((state, rest.next()?.parse().ok()?))
}

/// kubectl subcommands, to find the verb among flags and their values.
const KUBECTL_VERBS: &[&str] = &[
    "port-forward",
    "exec",
    "attach",
    "proxy",
    "logs",
    "get",
    "events",
    "apply",
    "create",
    "delete",
    "patch",
    "replace",
    "scale",
    "rollout",
    "drain",
    "cordon",
    "uncordon",
    "label",
    "annotate",
    "debug",
    "cp",
    "auth",
    "describe",
    "top",
    "version",
    "config",
];

/// True for a process that streams until someone stops it: kubectl port-forward, exec,
/// attach, proxy, logs -f, get or events with a watch, and stern or websocat. Anything
/// else, helm and kubectl apply or delete among them, is left to finish on its own: killing
/// a helm upgrade half way leaves the release pending in the cluster.
fn is_streaming_command(argv: &[String]) -> bool {
    let Some(program) = argv.first() else {
        return false;
    };
    let name = program.rsplit('/').next().unwrap_or(program);
    if name.contains("stern") || name.contains("websocat") {
        return true;
    }
    if !name.contains("kubectl") {
        return false;
    }
    let args = &argv[1..];
    let has = |flags: &[&str]| {
        args.iter().any(|arg| {
            flags
                .iter()
                .any(|flag| arg == flag || *arg == format!("{flag}=true"))
        })
    };
    match args
        .iter()
        .find(|arg| KUBECTL_VERBS.contains(&arg.as_str()))
    {
        Some(verb) => match verb.as_str() {
            "port-forward" | "exec" | "attach" | "proxy" => true,
            "logs" => has(&["-f", "--follow"]),
            "get" | "events" => has(&["-w", "--watch", "--watch-only"]),
            _ => false,
        },
        None => false,
    }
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

/// Kills the streaming processes the page started (see `is_streaming_command`) and everything
/// below them. Returns how many processes the signal actually reached.
#[cfg(target_os = "linux")]
fn stop_page_processes() -> usize {
    use std::fs;
    let own = std::process::id();
    let mut parents: Vec<(u32, u32)> = Vec::new();
    let mut zombies: HashSet<u32> = HashSet::new();
    for entry in fs::read_dir("/proc").into_iter().flatten().flatten() {
        let Some(pid) = entry
            .file_name()
            .to_str()
            .and_then(|n| n.parse::<u32>().ok())
        else {
            continue;
        };
        let Ok(stat) = fs::read_to_string(format!("/proc/{pid}/stat")) else {
            continue;
        };
        if let Some((state, ppid)) = state_and_parent_from_stat(&stat) {
            if state == 'Z' {
                zombies.insert(pid);
            }
            parents.push((pid, ppid));
        }
    }
    let roots: Vec<u32> = parents
        .iter()
        .filter(|(pid, ppid)| *ppid == own && !zombies.contains(pid))
        .map(|(pid, _)| *pid)
        .filter(|pid| {
            let argv: Vec<String> = fs::read(format!("/proc/{pid}/cmdline"))
                .unwrap_or_default()
                .split(|byte| *byte == 0)
                .filter(|part| !part.is_empty())
                .map(|part| String::from_utf8_lossy(part).into_owned())
                .collect();
            is_streaming_command(&argv)
        })
        .collect();
    with_descendants(&roots, &parents)
        .into_iter()
        .filter(|pid| !zombies.contains(pid))
        .filter(|pid| {
            let Ok(pid) = libc::pid_t::try_from(*pid) else {
                return false;
            };
            // SAFETY: kill(2) takes plain integers; pid is a process below this app.
            unsafe { libc::kill(pid, libc::SIGKILL) == 0 }
        })
        .count()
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
    fn reads_state_and_parent_even_with_spaces_and_brackets_in_the_name() {
        assert_eq!(
            state_and_parent_from_stat("4242 (kube ctl) S 100 4242 4242 0"),
            Some(('S', 100))
        );
        assert_eq!(
            state_and_parent_from_stat("7 (a) b) Z 1 7 7"),
            Some(('Z', 1))
        );
        assert_eq!(state_and_parent_from_stat("garbage"), None);
    }

    fn argv(line: &str) -> Vec<String> {
        line.split_whitespace().map(str::to_string).collect()
    }

    #[test]
    fn stops_streams_and_lets_cluster_changes_finish() {
        let k = "/usr/bin/rozoom-kubectl --kubeconfig /tmp/c.yaml";
        for streaming in [
            format!("{k} port-forward -n web pod/a 8080:80"),
            format!("{k} exec -i -n web -c app pod-a -- sh -lc sleep"),
            format!("{k} attach -it pod-a"),
            format!("{k} proxy --port=0"),
            format!("{k} logs -f pod-a"),
            format!("{k} logs pod-a --follow=true"),
            format!("{k} get pods -A -w -o json"),
            format!("{k} get events --watch-only"),
            "/usr/bin/rozoom-stern -n web app".to_string(),
            "/usr/bin/rozoom-websocat ws://127.0.0.1:1".to_string(),
        ] {
            assert!(is_streaming_command(&argv(&streaming)), "{streaming}");
        }
        for finishing in [
            "/usr/bin/rozoom-helm upgrade --install app chart -n web".to_string(),
            "/usr/bin/rozoom-helm rollback app 2".to_string(),
            format!("{k} apply -f -"),
            format!("{k} delete pod pod-a"),
            format!("{k} drain node-1 --ignore-daemonsets"),
            format!("{k} rollout restart deploy/app"),
            format!("{k} logs pod-a --tail=100"),
        ] {
            assert!(!is_streaming_command(&argv(&finishing)), "{finishing}");
        }
        assert!(!is_streaming_command(&[]));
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
