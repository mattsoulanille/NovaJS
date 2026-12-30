//! data_source.ts: where the loader's bytes come from.

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Fork {
    Data,
    Resource,
}

#[derive(Debug, Clone)]
pub enum SourceError {
    /// A missing entry (ENOENT).
    NotFound(String),
    /// TS ResourceForkUnavailableError (a source without resource forks).
    ResourceForkUnavailable(String),
    Other(String),
}

impl SourceError {
    pub fn message(&self) -> &str {
        match self {
            SourceError::NotFound(m) | SourceError::ResourceForkUnavailable(m) | SourceError::Other(m) => m,
        }
    }
}

pub trait DataSource {
    /// Missing -> Ok(false); any other failure -> Err.
    fn is_directory(&self, p: &str) -> Result<bool, SourceError>;
    fn readdir(&self, p: &str) -> Result<Vec<String>, SourceError>;
    fn read_file(&self, p: &str, fork: Fork) -> Result<Vec<u8>, SourceError>;
}

/// NodeDataSource: real paths; resource forks via `<file>/..namedfork/rsrc`
/// (macOS only; elsewhere that read fails like node's does).
pub struct FsSource;

impl DataSource for FsSource {
    fn is_directory(&self, p: &str) -> Result<bool, SourceError> {
        match std::fs::metadata(p) {
            Ok(m) => Ok(m.is_dir()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
            Err(e) => Err(SourceError::Other(format!("{}: {}", p, e))),
        }
    }
    fn readdir(&self, p: &str) -> Result<Vec<String>, SourceError> {
        let rd = std::fs::read_dir(p).map_err(|e| SourceError::Other(format!("{}: {}", p, e)))?;
        let mut out = Vec::new();
        for e in rd {
            let e = e.map_err(|e| SourceError::Other(e.to_string()))?;
            out.push(e.file_name().to_string_lossy().into_owned());
        }
        Ok(out)
    }
    fn read_file(&self, p: &str, fork: Fork) -> Result<Vec<u8>, SourceError> {
        let path = match fork {
            Fork::Data => p.to_string(),
            Fork::Resource => format!("{}/..namedfork/rsrc", p),
        };
        std::fs::read(&path).map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                SourceError::NotFound(format!("{}: {}", path, e))
            } else {
                SourceError::Other(format!("{}: {}", path, e))
            }
        })
    }
}

/// BlobDataSource: an in-memory tree of data forks (for wasm / tests).
pub struct MemSource {
    files: Vec<(String, Vec<u8>)>,
}

impl MemSource {
    pub fn new() -> Self {
        MemSource { files: Vec::new() }
    }
    pub fn add(&mut self, path: &str, data: Vec<u8>) {
        let key = path.trim_start_matches("./").trim_start_matches('/').to_string();
        self.files.push((key, data));
    }
    fn key(p: &str) -> String {
        let p = p.trim_start_matches("./").trim_start_matches('/').trim_end_matches('/');
        if p == "." {
            String::new()
        } else {
            p.to_string()
        }
    }
}

impl Default for MemSource {
    fn default() -> Self {
        Self::new()
    }
}

impl DataSource for MemSource {
    fn is_directory(&self, p: &str) -> Result<bool, SourceError> {
        let k = Self::key(p);
        if k.is_empty() {
            return Ok(true);
        }
        let prefix = format!("{}/", k);
        Ok(self.files.iter().any(|(f, _)| f.starts_with(&prefix)))
    }
    fn readdir(&self, p: &str) -> Result<Vec<String>, SourceError> {
        let k = Self::key(p);
        let prefix = if k.is_empty() { String::new() } else { format!("{}/", k) };
        let mut out: Vec<String> = Vec::new();
        for (f, _) in &self.files {
            if let Some(rest) = f.strip_prefix(&prefix) {
                let child = rest.split('/').next().unwrap_or("").to_string();
                if !child.is_empty() && !out.contains(&child) {
                    out.push(child);
                }
            }
        }
        if out.is_empty() && !self.is_directory(p)? {
            return Err(SourceError::Other(format!("ENOENT: no such directory: {}", p)));
        }
        Ok(out)
    }
    fn read_file(&self, p: &str, fork: Fork) -> Result<Vec<u8>, SourceError> {
        let k = Self::key(p);
        let f = self.files.iter().find(|(f, _)| *f == k).ok_or_else(|| SourceError::Other(format!("ENOENT: {}", p)))?;
        match fork {
            Fork::Data => Ok(f.1.clone()),
            Fork::Resource => Err(SourceError::ResourceForkUnavailable(p.to_string())),
        }
    }
}
