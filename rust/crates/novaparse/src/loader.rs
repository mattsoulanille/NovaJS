//! Port of IDSpaceHandler (id_space_handler.ts), readNovaFile and
//! readFileResources (read_nova_file.ts): which files load, in which
//! order, under which namespace, and the flag / control-bit namespacing
//! built over the loaded set.

use crate::flags::{build_flag_map, scan_base_flag_set, FlagMap};
use crate::ncb;
use crate::paths::{extname, is_not_data_name, join};
use crate::resources::*;
use crate::source::{DataSource, Fork, SourceError};
use crate::space::{proxy_set, OMap, Res, Space};
use resource_fork::{parse_resource_fork, ResourceMap};

pub const RESERVED_PLUGIN_PREFIXES: &[&str] = &["nova", "physical"];
pub const PLUGIN_FILE_EXTENSIONS: &[&str] = &[".ndat", ".npif", ".plug", ".rez"];
const DATA_FORK_EXTENSIONS: &[&str] = &[".ndat", ".npif", ".rez"];

/// comparePluginNames
pub fn compare_plugin_names(a: &str, b: &str) -> std::cmp::Ordering {
    let la = a.to_lowercase();
    let lb = b.to_lowercase();
    if la != lb {
        return utf16_cmp(&la, &lb);
    }
    utf16_cmp(a, b)
}

/// JS `<` on strings: UTF-16 code unit order.
fn utf16_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

pub fn plugin_base_name(name: &str, is_dir: bool) -> String {
    if is_dir {
        return name.to_string();
    }
    let ext = extname(name);
    if PLUGIN_FILE_EXTENSIONS.contains(&ext.to_lowercase().as_str()) {
        name[..name.len() - ext.len()].to_string()
    } else {
        name.to_string()
    }
}

pub fn plugin_prefix_for(name: &str, claimed: &[String], is_dir: bool) -> String {
    let prefix = plugin_base_name(name, is_dir);
    if !RESERVED_PLUGIN_PREFIXES.contains(&prefix.as_str()) {
        return prefix;
    }
    let claimed: Vec<String> = claimed.iter().map(|p| p.to_lowercase()).collect();
    let mut rekeyed = prefix.clone();
    loop {
        rekeyed.push_str("-plugin");
        if !(RESERVED_PLUGIN_PREFIXES.contains(&rekeyed.as_str()) || claimed.contains(&rekeyed.to_lowercase())) {
            break;
        }
    }
    eprintln!("Plug-in \"{}\" uses the reserved namespace \"{}\"; it is loaded as \"{}\".", name, prefix, rekeyed);
    rekeyed
}

pub struct PluginEntry {
    pub name: String,
    pub path: String,
    pub prefix: String,
    pub is_dir: bool,
    pub stat_error: Option<String>,
}

/// readdir minus dotfiles, sorted by comparePluginNames.
fn sorted_dir(source: &dyn DataSource, p: &str) -> Result<Vec<String>, SourceError> {
    let mut names: Vec<String> = source.readdir(p)?.into_iter().filter(|n| !n.starts_with('.')).collect();
    names.sort_by(|a, b| compare_plugin_names(a, b));
    Ok(names)
}

/// resolvePluginEntries
pub fn resolve_plugin_entries(source: &dyn DataSource, plugins_path: &str) -> Result<Vec<PluginEntry>, String> {
    if !source.is_directory(plugins_path).map_err(|e| e.message().to_string())? {
        return Err(format!("Plug-ins must be a directory. Got {} instead", plugins_path));
    }
    let names = sorted_dir(source, plugins_path).map_err(|e| e.message().to_string())?;
    let stated: Vec<(String, String, bool, Option<String>)> = names
        .into_iter()
        .map(|name| {
            let path = join(plugins_path, &name);
            match source.is_directory(&path) {
                Ok(d) => (name, path, d, None),
                Err(e) => (name, path, false, Some(e.message().to_string())),
            }
        })
        .collect();
    let claimed: Vec<String> = stated
        .iter()
        .map(|(n, _, d, _)| plugin_base_name(n, *d))
        .filter(|p| !RESERVED_PLUGIN_PREFIXES.contains(&p.as_str()))
        .collect();
    let entries: Vec<PluginEntry> = stated
        .into_iter()
        .map(|(name, path, is_dir, stat_error)| PluginEntry {
            prefix: plugin_prefix_for(&name, &claimed, is_dir),
            name,
            path,
            is_dir,
            stat_error,
        })
        .collect();
    let mut by_prefix: Vec<(String, Vec<String>)> = Vec::new();
    for e in &entries {
        let k = e.prefix.to_lowercase();
        match by_prefix.iter_mut().find(|(p, _)| *p == k) {
            Some((_, v)) => v.push(e.name.clone()),
            None => by_prefix.push((k, vec![e.name.clone()])),
        }
    }
    let conflicts: Vec<String> =
        by_prefix.into_iter().filter(|(_, v)| v.len() > 1).map(|(_, v)| v.join(" and ")).collect();
    if !conflicts.is_empty() {
        return Err(format!("Plug-in name conflict in {}: {}", plugins_path, conflicts.join("; ")));
    }
    Ok(entries)
}

/// Why a file was not loaded.
#[derive(Debug)]
pub enum FileError {
    NotAPlugin(String),
    ResourceForkUnavailable(String),
    Other(String),
}

impl FileError {
    pub fn message(&self) -> &str {
        match self {
            FileError::NotAPlugin(m) | FileError::ResourceForkUnavailable(m) | FileError::Other(m) => m,
        }
    }
}

fn source_err(e: SourceError) -> FileError {
    match e {
        SourceError::ResourceForkUnavailable(m) => FileError::ResourceForkUnavailable(m),
        e => FileError::Other(e.message().to_string()),
    }
}

/// looksLikeResourceFile
pub fn looks_like_resource_file(b: &[u8]) -> bool {
    if b.len() < 16 {
        return false;
    }
    if b.len() >= 4 && &b[0..4] == b"BRGR" {
        return true;
    }
    let u = |i: usize| u32::from_be_bytes(b[i..i + 4].try_into().unwrap()) as u64;
    let (data_offset, map_offset, data_length, map_length) = (u(0), u(4), u(8), u(12));
    data_offset >= 16
        && map_length >= 28
        && data_offset + data_length <= b.len() as u64
        && map_offset + map_length <= b.len() as u64
}

/// readFileResources: the bytes of whichever fork holds the resources.
/// (Returns the bytes; the caller parses them, as both paths end in
/// parseResourceFork over these bytes.)
fn read_file_bytes(source: &dyn DataSource, path: &str) -> Result<(Vec<u8>, bool), FileError> {
    let ext = extname(path).to_lowercase();
    if DATA_FORK_EXTENSIONS.contains(&ext.as_str()) {
        return Ok((source.read_file(path, Fork::Data).map_err(source_err)?, false));
    }
    let data = source.read_file(path, Fork::Data).ok();
    if let Some(d) = data {
        if !d.is_empty() {
            if !looks_like_resource_file(&d) {
                return Err(FileError::NotAPlugin(path.to_string()));
            }
            // A parse failure here is NotAPlugin (checked by the caller).
            return Ok((d, true));
        }
    }
    Ok((source.read_file(path, Fork::Resource).map_err(source_err)?, false))
}

/// Construct every resource of one type from a file, as readNovaFile does.
fn add_type<T: Construct>(rf: &ResourceMap, ty: &str, map: &mut OMap<Res<T>>, ns: &str, path: &str) -> usize {
    let mut n = 0;
    if let Some(list) = rf.get(ty) {
        for res in list {
            match T::construct(res.id, res.data) {
                Ok(r) => {
                    proxy_set(map, ns, res.id, &res.name, r);
                    n += 1;
                }
                Err(e) => eprintln!("NovaParse: SKIPPED malformed {} id {} in {}: {}", ty, res.id, path, e),
            }
        }
    }
    n
}

/// readNovaFile, for the kept types.
fn read_nova_file(space: &mut Space, rf: &ResourceMap, ns: &str, path: &str) -> usize {
    let mut n = 0;
    n += add_type(rf, "bööm", &mut space.boom, ns, path);
    n += add_type(rf, "chär", &mut space.chr, ns, path);
    n += add_type(rf, "crön", &mut space.cron, ns, path);
    n += add_type(rf, "dësc", &mut space.desc, ns, path);
    n += add_type(rf, "düde", &mut space.dude, ns, path);
    n += add_type(rf, "flët", &mut space.flet, ns, path);
    n += add_type(rf, "gövt", &mut space.govt, ns, path);
    n += add_type(rf, "ïntf", &mut space.intf, ns, path);
    n += add_type(rf, "jünk", &mut space.junk, ns, path);
    n += add_type(rf, "mïsn", &mut space.misn, ns, path);
    n += add_type(rf, "nëbu", &mut space.nebu, ns, path);
    n += add_type(rf, "öops", &mut space.oops, ns, path);
    n += add_type(rf, "oütf", &mut space.outf, ns, path);
    n += add_type(rf, "përs", &mut space.pers, ns, path);
    n += add_type(rf, "PICT", &mut space.pict, ns, path);
    n += add_type(rf, "ränk", &mut space.rank, ns, path);
    n += add_type(rf, "rlëD", &mut space.rled, ns, path);
    n += add_type(rf, "röid", &mut space.roid, ns, path);
    n += add_type(rf, "shän", &mut space.shan, ns, path);
    n += add_type(rf, "shïp", &mut space.ship, ns, path);
    n += add_type(rf, "snd ", &mut space.snd, ns, path);
    n += add_type(rf, "spïn", &mut space.spin, ns, path);
    n += add_type(rf, "spöb", &mut space.spob, ns, path);
    n += add_type(rf, "STR#", &mut space.strn, ns, path);
    n += add_type(rf, "sÿst", &mut space.syst, ns, path);
    n += add_type(rf, "wëap", &mut space.weap, ns, path);
    n
}

pub struct Loaded {
    pub space: Space,
    pub flag_map: FlagMap,
    pub control_bits: ncb::ControlBitMap,
    pub plugin_prefix_order: Vec<String>,
    pub read_files: Vec<String>,
    pub skipped: Vec<(String, String)>,
}

struct Loader<'s> {
    source: &'s dyn DataSource,
    space: Space,
    plugin_prefix_order: Vec<String>,
    read_files: Vec<String>,
    skipped: Vec<(String, String)>,
}

impl<'s> Loader<'s> {
    fn report_skipped(&mut self, path: &str, e: &str) {
        eprintln!("NovaParse: skipped {}: {}", path, e);
        self.skipped.push((path.to_string(), e.to_string()));
    }

    /// addPlugin: Ok(false) when skipped by name.
    fn add_plugin(&mut self, path: &str, ns: &str) -> Result<bool, FileError> {
        let base = crate::paths::basename(path);
        if is_not_data_name(&base) {
            self.skipped.push((path.to_string(), "not game data (by its name)".into()));
            return Ok(false);
        }
        self.read_files.push(path.to_string());
        let (bytes, guarded) = read_file_bytes(self.source, path)?;
        let rf = match parse_resource_fork(&bytes) {
            Ok(rf) => rf,
            Err(e) => {
                return Err(if guarded { FileError::NotAPlugin(path.to_string()) } else { FileError::Other(e.0) })
            }
        };
        read_nova_file(&mut self.space, &rf, ns, path);
        Ok(true)
    }

    fn add_plugin_safe(&mut self, path: &str, ns: &str) {
        if let Err(e) = self.add_plugin(path, ns) {
            self.report_skipped(path, e.message());
        }
    }

    /// addDirectory
    fn add_directory(&mut self, dir: &str, ns: &str, fatal: bool) -> Result<(), String> {
        if !self.source.is_directory(dir).map_err(|e| e.message().to_string())? {
            return Err(format!("Must be a directory. Got {} instead", dir));
        }
        let names = sorted_dir(self.source, dir).map_err(|e| e.message().to_string())?;
        for name in names {
            let path = join(dir, &name);
            if self.source.is_directory(&path).unwrap_or(false) {
                eprintln!("NovaParse: skipped the folder {}", path);
                continue;
            }
            if fatal {
                match self.add_plugin(&path, ns) {
                    Ok(_) => {}
                    Err(FileError::Other(m)) => return Err(m),
                    Err(e) => self.report_skipped(&path, e.message()),
                }
            } else {
                self.add_plugin_safe(&path, ns);
            }
        }
        Ok(())
    }
}

/// IDSpaceHandler.build. `plugins` None = NovaSubPaths.novaPlugins null.
pub fn load(source: &dyn DataSource, root: &str, nova_files: &str, plugins: Option<&str>) -> Result<Loaded, String> {
    let nova_files_path = join(root, nova_files);
    let entries = match plugins {
        Some(p) => resolve_plugin_entries(source, &join(root, p))?,
        None => Vec::new(),
    };
    let mut l = Loader { source, space: Space::default(), plugin_prefix_order: Vec::new(), read_files: Vec::new(), skipped: Vec::new() };
    if !source.is_directory(&nova_files_path).map_err(|e| e.message().to_string())? {
        return Err(format!("Nova Files must be a directory. Got {} instead", nova_files_path));
    }
    l.add_directory(&nova_files_path, "nova", true)?;
    let base_flags = scan_base_flag_set(&l.space);
    let base_bits = ncb::scan_base_set(&mut l.space);
    for e in &entries {
        if !l.plugin_prefix_order.contains(&e.prefix) {
            l.plugin_prefix_order.push(e.prefix.clone());
        }
        if is_not_data_name(&e.name) {
            l.skipped.push((e.path.clone(), "not game data (by its name)".into()));
            continue;
        }
        if let Some(se) = &e.stat_error {
            l.report_skipped(&e.path.clone(), &se.clone());
            continue;
        }
        if e.is_dir {
            l.add_directory(&e.path, &e.prefix, false)?;
        } else {
            l.add_plugin_safe(&e.path, &e.prefix);
        }
    }
    let flag_map = build_flag_map(&l.space, base_flags, &l.plugin_prefix_order);
    let cb_map = ncb::build_map(&mut l.space, base_bits, &l.plugin_prefix_order);
    ncb::apply(&mut l.space, &cb_map)?;
    Ok(Loaded {
        space: l.space,
        flag_map,
        control_bits: cb_map,
        plugin_prefix_order: l.plugin_prefix_order,
        read_files: l.read_files,
        skipped: l.skipped,
    })
}
