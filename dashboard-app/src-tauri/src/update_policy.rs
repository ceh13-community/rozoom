//! Administrator switch for the update check.
//!
//! The update check is the only request the app sends on its own at start. A closed
//! network needs it off for every person on a machine, without each of them changing a
//! setting, so the administrator sets an environment variable for the app process
//! (system environment, /etc/environment, a launcher). The frontend asks this command
//! before any check and before Help > Check for Updates.

use std::ffi::OsStr;

pub const ENV_NAME: &str = "ROZOOM_DISABLE_UPDATE_CHECK";

#[tauri::command]
pub fn update_check_disabled_by_admin() -> bool {
    is_disabled(std::env::var_os(ENV_NAME).as_deref())
}

/// Set to 1, true, yes or on (any case, spaces around ignored) turns checks off. Unset,
/// empty, 0, false and anything else leaves them on.
pub fn is_disabled(value: Option<&OsStr>) -> bool {
    match value.and_then(OsStr::to_str) {
        Some(v) => matches!(
            v.trim().to_ascii_lowercase().as_str(),
            "1" | "true" | "yes" | "on"
        ),
        None => false,
    }
}

#[cfg(test)]
mod tests {
    use super::is_disabled;
    use std::ffi::OsStr;

    #[test]
    fn yes_values_turn_checks_off() {
        for v in ["1", "true", "TRUE", " yes ", "On"] {
            assert!(is_disabled(Some(OsStr::new(v))), "{v}");
        }
    }

    #[test]
    fn unset_empty_and_other_values_leave_checks_on() {
        assert!(!is_disabled(None));
        for v in ["", "0", "false", "no", "off", "disabled"] {
            assert!(!is_disabled(Some(OsStr::new(v))), "{v}");
        }
    }
}
