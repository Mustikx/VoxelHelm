# SignPath Artifact Configuration Guide

SignPath signs **only** VoxelHelm's first-party executables staged into `staging-unsigned/` by `.github/workflows/release-signpath.yml`:

- `VoxelHelm-v<version>-Setup-x64.exe` (NSIS installer & embedded uninstaller built from `Mustikx/VoxelHelm`)
- `VoxelHelm-v<version>-Portable-x64.exe` (Portable wrapper built from `Mustikx/VoxelHelm`)
- `VoxelHelm.exe` (VoxelHelm Electron host executable stamped with `ProductName: VoxelHelm`, `ProductVersion: <version>`)

## Explicit Third-Party Exclusion Policy

Upstream third-party components (`node_modules/electron/dist/*.dll`, `ffmpeg.dll`, `d3dcompiler_47.dll`, `vk_swiftshader.dll`, Adoptium/Oracle Java runtimes, Minecraft server JARs, mods/plugins, `playit.gg`) are **excluded** from `staging-unsigned/` and are **never** submitted to SignPath or re-signed with VoxelHelm's certificate.

## Reference SignPath Artifact Configuration (XML)

```xml
<?xml version="1.0" encoding="utf-8"?>
<artifact-configuration xmlns="http://signpath.io/artifact-configuration/v1">
  <pe-file pattern="VoxelHelm-v*-Setup-x64.exe" />
  <pe-file pattern="VoxelHelm-v*-Portable-x64.exe" />
  <pe-file pattern="VoxelHelm.exe" />
</artifact-configuration>
```
