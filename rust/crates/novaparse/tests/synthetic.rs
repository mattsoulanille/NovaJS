//! The Rust parser over the checked-in synthetic set
//! (packages/nova/test_fixtures/synthetic). The field-by-field oracle is
//! rust/parser_diff.sh (TS vs Rust); this pins the shape: every simulation
//! type present, nothing failing to parse, and a few values of the
//! non-ship parsers.

use novaparse::json::{Json, Obj};
use novaparse::source::{Fork, SourceError};
use novaparse::{parse_dir, parse_dir_with, DataSource, FsSource};

fn root() -> String {
    format!("{}/../../../packages/nova/test_fixtures/synthetic", env!("CARGO_MANIFEST_DIR"))
}

fn parsed() -> Obj {
    let d = parse_dir_with(&FsSource, &root(), true, true).expect("synthetic set loads");
    match d.to_json() {
        Json::Obj(o) => o,
        _ => unreachable!(),
    }
}

fn rec<'a>(o: &'a Obj, ty: &str, id: &str) -> &'a Obj {
    match o.get(ty).and_then(|t| match t {
        Json::Obj(t) => t.get(id),
        _ => None,
    }) {
        Some(Json::Obj(r)) => r,
        other => panic!("{} {}: {:?}", ty, id, other),
    }
}

#[test]
fn every_type_parses() {
    let o = parsed();
    let expected = [
        ("Ship", 6),
        ("Weapon", 23),
        ("Outfit", 41),
        ("Asteroid", 1),
        ("Planet", 13),
        ("System", 5),
        ("Govt", 4),
        ("Dude", 5),
        ("Fleet", 1),
        ("Junk", 2),
        ("Oops", 2),
        ("Mission", 19),
        ("Pers", 7),
        ("Cron", 1),
        ("PlayerStart", 1),
        ("Rank", 3),
        ("SpriteSheet", 12),
    ];
    for (ty, n) in expected {
        let Some(Json::Obj(t)) = o.get(ty) else { panic!("no {}", ty) };
        assert_eq!(t.0.len(), n, "{} count", ty);
        for (id, r) in &t.0 {
            let Json::Obj(r) = r else { panic!() };
            assert!(r.get("__error").is_none(), "{} {} failed: {:?}", ty, id, r.get("__error"));
        }
    }
    assert!(o.get("controlBitNamespaces").is_some());
}

/// #505: the readers took a beam's away.
#[test]
fn a_beam_has_the_submunitions_of_its_file() {
    let o = parsed();
    let sub = |weapon: &str| match rec(&o, "Weapon", weapon).get("submunitions") {
        Some(Json::Arr(a)) => match &a[..] {
            [Json::Obj(s)] => ["id", "count", "theta", "limit", "fireAtNearest", "subIfExpire"].map(|k| s.get(k).cloned()),
            _ => panic!("{weapon}: {a:?}"),
        },
        other => panic!("{weapon}: {other:?}"),
    };
    assert_eq!(rec(&o, "Weapon", "nova:164").get("type"), Some(&Json::from("BeamWeaponData")));
    assert_eq!(sub("nova:164"), [Json::from("nova:165"), 2.into(), 40f64.to_radians().into(), 3.into(), Json::Bool(false), Json::Bool(true)].map(Some));
    assert_eq!(sub("nova:165"), [Json::from("nova:164"), 1.into(), 0.into(), 2.into(), Json::Bool(true), Json::Bool(true)].map(Some));
}

/// The set, with the guidance of the beam 164 that the file has as 0 changed to `guidance`.
struct OfGuidance(i16);

impl DataSource for OfGuidance {
    fn is_directory(&self, p: &str) -> Result<bool, SourceError> {
        FsSource.is_directory(p)
    }
    fn readdir(&self, p: &str) -> Result<Vec<String>, SourceError> {
        FsSource.readdir(p)
    }
    fn read_file(&self, p: &str, fork: Fork) -> Result<Vec<u8>, SourceError> {
        let mut b = FsSource.read_file(p, fork)?;
        // Reload, duration, armor damage, shield damage, guidance, speed, ammo type and graphic: how the wëap begins.
        let begins: Vec<u8> = [45i16, 12, 1, 2, 0, 0, -1, -1].iter().flat_map(|n| n.to_be_bytes()).collect();
        let at: Vec<usize> = b.windows(begins.len()).enumerate().filter(|(_, w)| *w == begins).map(|(i, _)| i).collect();
        if p.ends_with("Synthetic Data.ndat") && fork == Fork::Data {
            assert_eq!(at.len(), 1, "{p}");
            b[at[0] + 8..at[0] + 10].copy_from_slice(&self.0.to_be_bytes());
        }
        Ok(b)
    }
}

/// Of every kind of beam, though the set has a plain one only.
#[test]
fn a_beam_of_each_kind_has_them() {
    for (code, guidance) in [(0, "beam"), (3, "beamTurret"), (10, "pointDefenseBeam")] {
        let Json::Obj(o) = parse_dir_with(&OfGuidance(code), &root(), true, false).expect("it loads").to_json() else { unreachable!() };
        let w = rec(&o, "Weapon", "nova:164");
        assert_eq!((w.get("type"), w.get("guidance")), (Some(&Json::from("BeamWeaponData")), Some(&Json::from(guidance))));
        assert_eq!(w.get("submunitions"), rec(&parsed(), "Weapon", "nova:164").get("submunitions"), "{guidance}");
        assert!(matches!(w.get("submunitions"), Some(Json::Arr(a)) if a.len() == 1), "{guidance}");
    }
}

#[test]
fn cron_and_oops() {
    let o = parsed();
    let c = rec(&o, "Cron", "nova:128");
    // The blank independent-news line is dropped; the Raiders' news names
    // a STR# that does not exist and so drops out.
    let Some(Json::Arr(ind)) = c.get("indNews") else { panic!() };
    assert_eq!(ind.len(), 2);
    let Some(Json::Arr(govt)) = c.get("govtNews") else { panic!() };
    assert_eq!(govt.len(), 1);
    assert_eq!(c.get("contribute"), Some(&Json::from("8")));
    assert_eq!(c.get("require"), Some(&Json::from("0")));
    assert_eq!(c.get("firstYear"), Some(&Json::from(1050)));

    let glut = rec(&o, "Oops", "nova:128");
    assert_eq!(glut.get("stellar"), Some(&Json::from("nova:128")));
    assert_eq!(glut.get("appliesToAll"), Some(&Json::Bool(false)));
    let shortage = rec(&o, "Oops", "nova:129");
    assert_eq!(shortage.get("stellar"), Some(&Json::Null));
    assert_eq!(shortage.get("appliesToAll"), Some(&Json::Bool(true)));
}

#[test]
fn output_is_deterministic() {
    let a = parse_dir(&FsSource, &root(), true).unwrap().to_json().to_string();
    let b = parse_dir(&FsSource, &root(), true).unwrap().to_json().to_string();
    assert_eq!(a, b);
}

#[test]
fn sprite_sheets_only_when_asked() {
    let d = parse_dir(&FsSource, &root(), true).unwrap();
    assert!(d.sprite_sheet.is_none());
}

#[test]
fn sprite_sheet_hulls_shape() {
    // The field-by-field oracle is parser_diff (TS vs Rust, -0 included);
    // this pins the totals so a silent change in the pipeline shows here.
    let o = parsed();
    let Some(Json::Obj(t)) = o.get("SpriteSheet") else { panic!() };
    let (mut frames, mut multi, mut points, mut neg_zero) = (0, 0, 0, 0);
    for (_, r) in &t.0 {
        let Json::Obj(r) = r else { panic!() };
        let Some(Json::Arr(hulls)) = r.get("hulls") else { panic!() };
        for f in hulls {
            let Json::Arr(polys) = f else { panic!() };
            frames += 1;
            if polys.len() > 1 {
                multi += 1;
            }
            for p in polys {
                let Json::Arr(pts) = p else { panic!() };
                for q in pts {
                    let Json::Arr(xy) = q else { panic!() };
                    points += 1;
                    for v in xy {
                        if let Json::Num(n) = v {
                            if *n == 0.0 && n.is_sign_negative() {
                                neg_zero += 1;
                            }
                        }
                    }
                }
            }
        }
    }
    assert_eq!((frames, multi, points, neg_zero), (205, 36, 1333, 48));
}
