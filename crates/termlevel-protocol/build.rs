fn main() -> Result<(), Box<dyn std::error::Error>> {
    println!("cargo:rerun-if-changed=proto/termlevel.proto");
    println!("cargo:rerun-if-changed=proto/workspace.proto");
    println!("cargo:rerun-if-changed=proto/transfer.proto");
    let protoc = protoc_bin_vendored::protoc_bin_path()?;
    // SAFETY: build script runs single-threaded before invoking protoc.
    unsafe {
        std::env::set_var("PROTOC", protoc);
    }
    tonic_prost_build::configure()
        .build_server(true)
        .build_client(true)
        .type_attribute("termlevel.v1.SessionInfo", "#[derive(serde::Serialize)]")
        .type_attribute("termlevel.v1.ProgressInfo", "#[derive(serde::Serialize)]")
        .type_attribute("termlevel.v1.ActivityInfo", "#[derive(serde::Serialize)]")
        .type_attribute(
            "termlevel.v1.TerminalStatusInfo",
            "#[derive(serde::Serialize)]",
        )
        .type_attribute(
            "termlevel.v1.ResolvedProgress",
            "#[derive(serde::Serialize)]",
        )
        .type_attribute("termlevel.v1.SessionContext", "#[derive(serde::Serialize)]")
        .type_attribute("termlevel.v1.UserVar", "#[derive(serde::Serialize)]")
        .type_attribute("termlevel.v1.DaemonStatus", "#[derive(serde::Serialize)]")
        .type_attribute(
            "termlevel.v1.WorkspaceDiagnostics",
            "#[derive(serde::Serialize)]",
        )
        .compile_protos(
            &[
                "proto/termlevel.proto",
                "proto/workspace.proto",
                "proto/transfer.proto",
            ],
            &["proto"],
        )?;
    Ok(())
}
