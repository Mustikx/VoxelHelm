# SignPath Artifact Configuration Guide (Inside-Out Pipeline)

VoxelHelm uses a **two-stage inside-out signing pipeline** so that `VoxelHelm.exe` inside the NSIS installer and Portable package is signed *before* outer packaging:

1. **Stage 1 — Inner Application Host (`artifact-configuration-app.xml`):**
   - Signs `VoxelHelm.exe` inside the unpacked Electron staging folder (`dist/win-unpacked/`) **prior** to NSIS/Portable packaging.
   - Enforces `product-name="VoxelHelm"`, `product-version="${version}"`, `file-version="${version}"`.
   - **Eligibility Note:** `VoxelHelm.exe` is an Electron host executable modified with VoxelHelm's icon, version resources, and ASAR integrity fuse. Confirm SignPath Foundation eligibility for signing the modified Electron host executable before enabling `SIGNPATH_SIGN_INNER_EXE=true`.
2. **Stage 2 — Outer Packages (`artifact-configuration-packages.xml`):**
   - Signs `VoxelHelm-v${version}-Setup-x64.exe` and `VoxelHelm-v${version}-Portable-x64.exe` built via `electron-builder --prepackaged dist/win-unpacked`.
   - Enforces `product-name="VoxelHelm"`, `product-version="${version}"`, `file-version="${version}"`.

## Explicit Third-Party Exclusion Policy

Upstream third-party components (`node_modules/electron/dist/*.dll`, `ffmpeg.dll`, `d3dcompiler_47.dll`, `vk_swiftshader.dll`, Adoptium/Oracle Java runtimes, Minecraft server JARs, mods/plugins, `playit.gg`) are **excluded** from SignPath artifact staging and are **never** re-signed with VoxelHelm's certificate.

## Schema-Valid XML Files

- [`artifact-configuration-app.xml`](artifact-configuration-app.xml)
- [`artifact-configuration-packages.xml`](artifact-configuration-packages.xml)
