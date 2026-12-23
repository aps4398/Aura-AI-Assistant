# Aura-Animation Integration & License Attribution

The animation clips and configuration in `public/aura-animation/` are integrated from:

- **Source Repository**: https://github.com/aps4398/Aura-Animation
- **Repository Commit**: `5031b53204511e0e5eef38686d9ef6f632f8d2bd`
- **Repository Author**: Amey (`ameysahare4398@gmail.com`)
- **Repository License File**: **None included** in the repository at the time of inspection.

## License Separation Notice

### 1. Repository Code & Exported Bundle
- The source repository contains a compiled static web export (`index.html`, `assets/index-CiNBQv2x.js`, `assets/style-CaUbA2Mx.css`) with **no `LICENSE` file**.
- Those pre-compiled bundle files were **excluded** from this integration to avoid duplicate Three.js renderers and iframe embedding.

### 2. VRMA Animation Assets (`animations/*.vrma`)
- 19 VRM Animation clips (`Angry`, `Blush`, `Clapping`, `FullBody`, `Goodbye`, `Greeting`, `Jump`, `LookAround`, `Peace`, `Pose`, `Relax`, `Sad`, `Shoot`, `Sleepy`, `Spin`, `Squat`, `Surprised`, `Thinking`, `Wave`) are included in `public/aura-animation/animations/`.
- **No separate license or authorship metadata** is embedded in the `.vrma` files or the repository. Verify rights with the original animation author/creator before commercial redistribution.

### 3. Primary Avatar Model (`public/models/aura.vrm`)
- Byte-identical to `assets/model/aura.vrm` in `Aura-Animation` (MD5: `3300c4eb4e511e68e3ed2e10565a43b9`).
- Reused directly from `public/models/aura.vrm` (no duplicate 5.5 MB copy).
- **Embedded VRM 0.x License Metadata**:
  - Title: `MetaPerson Avatar` (v0.1)
  - Author: `VTubeMe`
  - License: `CC_BY` (Creative Commons Attribution — credit required)
  - Allowed Users: `Everyone`
  - Commercial Usage: `Allow`
  - Violent Usage: `Allow`
  - Sexual Usage: `Allow`

## Excluded Assets
- `assets/background-image/alpine-boardwalk.webp`, `bg.jpg`, `icon.jpg`, `tutorial/import/*.webp` (not needed — AURA AI uses its own holographic chamber & emitter dais).
- `assets/index-CiNBQv2x.js`, `assets/style-CaUbA2Mx.css`, `index.html` (pre-compiled app bundle excluded in favor of native integration into AURA AI's single Three.js renderer).
