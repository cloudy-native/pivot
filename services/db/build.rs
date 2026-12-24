//! Lists `migrations/*.sql` for `src/migrate.rs`, in file name order, so adding a migration is adding its file.
use std::{env, fmt::Write, fs, path::Path};

fn main() {
    let dir = Path::new(&env::var("CARGO_MANIFEST_DIR").unwrap()).join("migrations");
    println!("cargo::rerun-if-changed=migrations");
    let mut names: Vec<String> = fs::read_dir(&dir)
        .unwrap()
        .map(|f| f.unwrap().file_name().into_string().unwrap())
        .map(|f| match f.strip_suffix(".sql") {
            Some(name) => name.to_owned(),
            None => panic!("migrations/{f} is not a .sql file"),
        })
        .collect();
    names.sort();
    let mut list = String::from("&[\n");
    for name in names {
        let numbered = name.as_bytes().get(4) == Some(&b'_')
            && name.bytes().take(4).all(|b| b.is_ascii_digit());
        assert!(
            numbered,
            "migrations/{name}.sql needs a name like 0023_what_it_adds.sql"
        );
        let file = dir.join(format!("{name}.sql"));
        writeln!(list, "    ({name:?}, include_str!({file:?})),").unwrap();
    }
    list.push(']');
    fs::write(
        Path::new(&env::var("OUT_DIR").unwrap()).join("migrations.rs"),
        list,
    )
    .unwrap();
}
