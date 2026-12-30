//! The bits of novaparse posix_path.ts the loader uses.

/// path.posix.extname (node's algorithm, as ported in posix_path.ts).
pub fn extname(p: &str) -> String {
    let chars: Vec<char> = p.chars().collect();
    let mut start_dot: isize = -1;
    let mut start_part: isize = 0;
    let mut end: isize = -1;
    let mut matched_slash = true;
    let mut pre_dot_state = 0;
    let mut i = chars.len() as isize - 1;
    while i >= 0 {
        let c = chars[i as usize];
        if c == '/' {
            if !matched_slash {
                start_part = i + 1;
                break;
            }
            i -= 1;
            continue;
        }
        if end == -1 {
            matched_slash = false;
            end = i + 1;
        }
        if c == '.' {
            if start_dot == -1 {
                start_dot = i;
            } else if pre_dot_state != 1 {
                pre_dot_state = 1;
            }
        } else if start_dot != -1 {
            pre_dot_state = -1;
        }
        i -= 1;
    }
    if start_dot == -1
        || end == -1
        || pre_dot_state == 0
        || (pre_dot_state == 1 && start_dot == end - 1 && start_dot == start_part + 1)
    {
        return String::new();
    }
    chars[start_dot as usize..end as usize].iter().collect()
}

pub fn join(dir: &str, name: &str) -> String {
    if dir.is_empty() {
        return name.to_string();
    }
    if dir.ends_with('/') {
        format!("{}{}", dir, name)
    } else {
        format!("{}/{}", dir, name)
    }
}

pub fn basename(p: &str) -> String {
    let t = p.trim_end_matches('/');
    match t.rfind('/') {
        Some(i) => t[i + 1..].to_string(),
        None => t.to_string(),
    }
}

/// not_data_names.ts NOT_DATA_EXTENSIONS.
pub const NOT_DATA_EXTENSIONS: &[&str] = &[
    ".mp3", ".mov", ".mp4", ".m4v", ".avi", ".wav", ".aif", ".aiff", ".mid", ".m4a", ".ttf", ".otf", ".ttc",
    ".dfont", ".gif", ".png", ".jpg", ".jpeg", ".pict", ".pct", ".bmp", ".tif", ".tiff", ".icns", ".ico", ".txt",
    ".rtf", ".rtfd", ".pdf", ".doc", ".docx", ".html", ".htm", ".md", ".log", ".csv", ".zip", ".sit", ".sitx",
    ".hqx", ".bin", ".7z", ".dmg", ".gz", ".tgz", ".tar", ".rar", ".app", ".exe", ".sh", ".command", ".url",
    ".webloc", ".nplay", ".plt",
];

pub fn is_not_data_name(name: &str) -> bool {
    name.starts_with('.') || NOT_DATA_EXTENSIONS.contains(&extname(name).to_lowercase().as_str())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn extname_matches_node() {
        assert_eq!(extname("a.ndat"), ".ndat");
        assert_eq!(extname("X 1.0"), ".0");
        assert_eq!(extname(".DS_Store"), "");
        assert_eq!(extname(".."), "");
        assert_eq!(extname("a."), ".");
        assert_eq!(extname("a..b"), ".b");
        assert_eq!(extname("dir.x/file"), "");
        assert_eq!(extname("Music.MP3"), ".MP3");
    }
}
