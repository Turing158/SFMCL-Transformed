#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
fn main() {
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() == Some(std::ffi::OsStr::new("--import-channel")) {
        let (Some(channel), Some(file), None) = (args.next(), args.next(), args.next()) else {
            let command = if cfg!(target_os = "linux") {
                "sfmcl-t"
            } else {
                "SFMCL-T"
            };
            eprintln!(
                "用法：{command} --import-channel <curseforge|littleskin|playtogether> <文件>"
            );
            std::process::exit(2);
        };
        if let Err(error) =
            sfmcl_t_core::vault::import_channel(channel.to_str().unwrap_or_default(), file.as_ref())
        {
            eprintln!("渠道导入失败：{error}");
            std::process::exit(1);
        }
        println!("已保存当前用户的渠道配置");
        return;
    }
    sfmcl_t_app::run();
}
