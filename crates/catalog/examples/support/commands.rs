use anyhow::{bail, ensure, Context, Result};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
};
use syn::{
    parse::Parser, punctuated::Punctuated, visit::Visit, FnArg, GenericArgument, Item, Pat,
    PathArguments, ReturnType, Token, Type,
};

#[derive(Default)]
struct Handlers {
    names: BTreeSet<String>,
    error: Option<syn::Error>,
}
impl<'ast> Visit<'ast> for Handlers {
    fn visit_macro(&mut self, node: &'ast syn::Macro) {
        if node
            .path
            .segments
            .last()
            .is_some_and(|s| s.ident == "generate_handler")
        {
            match Punctuated::<syn::Path, Token![,]>::parse_terminated.parse2(node.tokens.clone()) {
                Ok(paths) => self.names.extend(
                    paths
                        .into_iter()
                        .filter_map(|p| p.segments.last().map(|s| s.ident.to_string())),
                ),
                Err(error) => self.error = Some(error),
            }
        }
        syn::visit::visit_macro(self, node);
    }
}
fn name(ty: &Type) -> Option<String> {
    match ty {
        Type::Path(p) => p.path.segments.last().map(|s| s.ident.to_string()),
        _ => None,
    }
}
fn optional(ty: &Type) -> bool {
    name(ty).is_some_and(|n| n == "Option")
}
fn generic_types(ty: &Type) -> Vec<&Type> {
    match ty {
        Type::Path(p) => match &p.path.segments.last().unwrap().arguments {
            PathArguments::AngleBracketed(args) => args
                .args
                .iter()
                .filter_map(|a| {
                    if let GenericArgument::Type(t) = a {
                        Some(t)
                    } else {
                        None
                    }
                })
                .collect(),
            _ => vec![],
        },
        _ => vec![],
    }
}
fn render(ty: &Type, imports: &mut BTreeSet<String>, folder: &Path) -> Result<String> {
    if let Type::Tuple(t) = ty {
        if t.elems.is_empty() {
            return Ok("void".into());
        }
    }
    let ident = name(ty).context("コマンドで未対応のRust型を使用しています")?;
    let types = generic_types(ty);
    match ident.as_str() {
        "String" | "str" => Ok("string".into()),
        "bool" => Ok("boolean".into()),
        // serde_json::Value: any JSON.
        "Value" => Ok("unknown".into()),
        "u8" | "u16" | "u32" | "u64" | "usize" | "i8" | "i16" | "i32" | "i64" | "isize" | "f32"
        | "f64" => Ok("number".into()),
        "Vec" if types.len() == 1 => Ok(format!("Array<{}>", render(types[0], imports, folder)?)),
        "Option" if types.len() == 1 => {
            Ok(format!("{} | null", render(types[0], imports, folder)?))
        }
        _ => {
            ensure!(
                types.is_empty(),
                "型 {ident} の型引数に対応していません。型生成を拡張してください"
            );
            ensure!(
                folder.join(format!("{ident}.ts")).is_file(),
                "{ident}.ts がありません。export_typesへRust型を追加してください"
            );
            imports.insert(ident.clone());
            Ok(ident)
        }
    }
}
fn camel(name: &str) -> String {
    let mut out = String::new();
    let mut upper = false;
    for c in name.chars() {
        if c == '_' {
            upper = true;
        } else if upper {
            out.extend(c.to_uppercase());
            upper = false;
        } else {
            out.push(c);
        }
    }
    out
}
pub fn generate(source: &str, folder: &Path) -> Result<String> {
    let file = syn::parse_file(source)?;
    let mut handlers = Handlers::default();
    handlers.visit_file(&file);
    if let Some(error) = handlers.error {
        return Err(error.into());
    }
    ensure!(
        !handlers.names.is_empty(),
        "Tauriのgenerate_handlerがありません"
    );
    let mut commands = BTreeMap::new();
    let mut imports = BTreeSet::new();
    for item in &file.items {
        let Item::Fn(function) = item else { continue };
        let command = function.sig.ident.to_string();
        if !handlers.names.contains(&command) {
            continue;
        }
        let attribute = function
            .attrs
            .iter()
            .find(|a| {
                a.path()
                    .segments
                    .last()
                    .is_some_and(|s| s.ident == "command")
            })
            .context("登録された関数にtauri::commandがありません")?;
        let mut snake = false;
        if matches!(attribute.meta, syn::Meta::List(_)) {
            attribute.parse_nested_meta(|meta| {
                if meta.path.is_ident("rename_all") {
                    let value: syn::LitStr = meta.value()?.parse()?;
                    snake = value.value() == "snake_case";
                } else {
                    return Err(meta.error("型生成で未対応のtauri::command属性です"));
                }
                Ok(())
            })?;
        }
        let mut args = vec![];
        let mut binary = false;
        for arg in &function.sig.inputs {
            let FnArg::Typed(arg) = arg else {
                bail!("コマンドのself引数は使用できません")
            };
            if name(&arg.ty).as_deref() == Some("Request") {
                binary = true;
                continue;
            }
            if name(&arg.ty).is_some_and(|n| {
                matches!(
                    n.as_str(),
                    "State" | "AppHandle" | "WebviewWindow" | "Webview" | "Window"
                )
            }) {
                continue;
            }
            let Pat::Ident(pattern) = arg.pat.as_ref() else {
                bail!("コマンド引数は識別子にしてください")
            };
            let raw = pattern.ident.to_string();
            let key = if snake { raw } else { camel(&raw) };
            args.push(format!(
                "{key}{}: {}",
                if optional(&arg.ty) { "?" } else { "" },
                render(&arg.ty, &mut imports, folder)?
            ));
        }
        let (result, error) = match &function.sig.output {
            ReturnType::Default => ("void".into(), "never".into()),
            ReturnType::Type(_, ty) if name(ty).is_some_and(|n| n == "Result") => {
                let types = generic_types(ty);
                ensure!(types.len() == 2, "Resultの型引数を指定してください");
                (
                    render(types[0], &mut imports, folder)?,
                    render(types[1], &mut imports, folder)?,
                )
            }
            ReturnType::Type(_, ty) => (render(ty, &mut imports, folder)?, "never".into()),
        };
        let args = if binary {
            ensure!(args.is_empty(), "バイナリIPCはJSON引数を指定できません");
            "ArrayBuffer".into()
        } else if args.is_empty() {
            "Record<string, never>".into()
        } else {
            format!("{{ {} }}", args.join("; "))
        };
        commands.insert(
            command,
            format!("{{ args: {args}; result: {result}; error: {error} }}"),
        );
    }
    ensure!(
        commands.keys().cloned().collect::<BTreeSet<_>>() == handlers.names,
        "登録されたコマンドを全て同じRustファイルに定義してください"
    );
    let mut output="// Generated from registered Rust Tauri command signatures by pnpm typegen. Do not edit.\n".to_string();
    for name in imports {
        output.push_str(&format!("import type {{ {name} }} from \"./{name}\";\n"));
    }
    output.push_str("\nexport type Commands = {\n");
    for (name, contract) in commands {
        output.push_str(&format!("  {name}: {contract};\n"));
    }
    output.push_str("};\nexport type CommandName = keyof Commands;\n");
    Ok(output)
}
pub fn export(source: &str, folder: &Path) -> Result<()> {
    std::fs::write(folder.join("Commands.ts"), generate(source, folder)?)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn contracts_follow_registered_signatures_and_reject_unknown_models() -> Result<()> {
        let dir = tempfile::tempdir()?;
        std::fs::write(dir.path().join("AppError.ts"), "")?;
        let source = r#"
            #[tauri::command] fn load(app:tauri::AppHandle, asset_id:String, page:Option<u32>)->Result<Vec<String>,AppError>{unimplemented!()}
            #[tauri::command] fn clear(){}
            #[tauri::command] fn unused(value:Unknown){}
            fn main(){ tauri::generate_handler![load,clear]; }
        "#;
        let generated = generate(source, dir.path())?;
        assert!(generated.contains("assetId: string; page?: number | null"));
        assert!(generated.contains("result: Array<string>; error: AppError"));
        assert!(generated.contains("args: Record<string, never>; result: void; error: never"));
        assert!(!generated.contains("unused:"));
        assert!(!generated.contains("app:"));
        assert!(generate(&source.replace("Vec<String>", "Unknown"), dir.path()).is_err());
        let snake = source.replace(
            "#[tauri::command] fn load",
            "#[tauri::command(rename_all = \"snake_case\")] fn load",
        );
        assert!(generate(&snake, dir.path())?.contains("asset_id: string"));
        Ok(())
    }
}
