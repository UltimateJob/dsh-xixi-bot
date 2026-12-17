# Xixi character assets

The character artwork in this directory is derived from community artwork by
**YunYueSama**. It is not an original artwork of this project.

## Source

- Author: YunYueSama
- Repository: https://github.com/YunYueSama/codex-deepseek-pet
- Source commit: `15aa825e16c832a049800797789506e639ddba09` (2026-12-15)
- Source files:
  - `assets/whale/portrait.png`
  - `codex-deepseek-pet/spritesheet-web.webp`
- License: 大肥鱼项目署名许可 1.0
  - Full license: [LICENSE-YunYueSama.txt](./LICENSE-YunYueSama.txt)
  - Attribution and third-party-reference terms: [ASSET_LICENSE-YunYueSama.md](./ASSET_LICENSE-YunYueSama.md)

The project license allows use, modification and redistribution with the
author and repository named and the license retained. Upstream community
reference artworks are not licensed by that project license; see
`ASSET_LICENSE-YunYueSama.md` for its upstream-rights statement.

The upstream repository names these files `LICENSE` and `ASSET_LICENSE.md`.
The copies here carry the `-YunYueSama` suffix so they cannot be confused with
this repository's own files; their text is unchanged.

## Modifications in this repository

These files are modified derivatives and are not presented as the author's
original files.

- `pet.webp`: rows `idle`, `failed`, `waiting` and `running` (source row
  indexes 0, 5, 6 and 7) were extracted from the 9-row, 8-column Codex
  spritesheet and re-encoded as a 4-row WebP. Each cell is 192×208.
- `icon.png` (repository root): a square crop of the source portrait
  (128, 60 to 384, 316) resized to 256×256 and saved as an optimized PNG.
  Used for the plugin icon, the sidebar entry, the native conversation header
  avatar and the welcome view's circular avatar.

## Attribution

When referencing the artwork, use the author and repository credit:

```text
作者：YunYueSama
仓库：https://github.com/YunYueSama/codex-deepseek-pet
```

The character name "汐汐" and the Personal Bot persona copy are project copy;
the visual character artwork is the third-party work credited above.
