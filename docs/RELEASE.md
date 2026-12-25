# 发布（Release）

本仓库是 pnpm workspace，发布物有两个 npm 包，**版本锁步**（同一个 `X.Y.Z`）：

| 发布顺序 | 包 | 位置 | 说明 |
|---|---|---|---|
| 1 | `@morning-start/dsh-context-enhance-sdk` | `packages/sdk` | 宿主侧运行时库；无 `dsh.bundle`，不带插件行 |
| 2 | `@morning-start/dsh-context-enhance` | 仓库根 | DSH 插件 bundle；依赖上者 `^X.Y.Z` |

## 发版步骤

1. 把根 `package.json` 与 `packages/sdk/package.json` 的 `version` 改成同一个新版本 `X.Y.Z`
   （当前仓库版本为 `0.3.0`；下一次发版把两者一起改成同一个新版本）。
2. `pnpm install`（确认 workspace 链接正常；通常 lockfile 无需变化）、`pnpm run check` 全部通过。
3. 提交后打 tag 并推送：

   ```bash
   git tag vX.Y.Z
   git push origin vX.Y.Z
   ```

4. GitHub Actions 的 [release.yml](../.github/workflows/release.yml) 由 tag 触发：
   - 校验 tag（去掉 `v`）同时等于根包与 SDK 包的 `version`；
   - `pnpm install --frozen-lockfile`，运行 `pnpm run check`（SDK 的 48 项单测 + 静态自检）；
   - 用 `pnpm pack` 分别打包 SDK 与根包（`pnpm pack` 会把根包的 `workspace:^` 改写成 `^X.Y.Z`；
     **不要用 `npm pack` / `npm publish` 直接对根目录操作**，否则 `workspace:` 协议不会被替换）；
   - 用 `npm publish <tarball> --provenance --access public` **先发 SDK、再发根包**；registry 上已存在
     的 `name@version` 会跳过（允许 tag 补建 Release 而不会重复发布）；
   - 创建 / 复用 GitHub Release，上传资产 `dsh-context-enhance.tgz`（根包 tarball）。

## 凭据

- 首选仓库 secret `NPM_TOKEN`（如果配置了）；否则走 OIDC Trusted Publishing。
- Trusted Publisher 是**每个包单独配置**的。根包 `@morning-start/dsh-context-enhance` 与
  SDK 包 `@morning-start/dsh-context-enhance-sdk` 均已配置（workflow `release.yml`，仓库
  `morning-start/dsh-context-enhance`，权限 `createPackage` + `createStagedPackage`）：

  | 字段 | 值 |
  |---|---|
  | Provider | GitHub Actions |
  | Repository | `morning-start/dsh-context-enhance` |
  | Workflow filename | `release.yml` |
  | Environment | 留空 |

  仍可用 `npm trust list <package>`（需要账号 2FA）核对；新增包或改包名/仓库后需要为新包
  重新配置，旧的信任不会跟过来。
- 本地非 CI 发布（需要 npm 账号具备 2FA / bypass-2FA token）：在 `packages/sdk` 与根目录分别
  `pnpm publish --no-git-checks --access public`（顺序同上；需先 `NPM_TOKEN` 登录并显式指定
  `--registry=https://registry.npmjs.org`）。

## 发布前的本地自检

```bash
pnpm install
pnpm run check
# 看两个 tarball 的内容（不会发布）
mkdir -p /tmp/pack-sdk /tmp/pack-root
(cd packages/sdk && pnpm pack --pack-destination /tmp/pack-sdk)
pnpm pack --pack-destination /tmp/pack-root
# 根 tarball 的 package.json 中依赖必须是 "^X.Y.Z"，不能出现 "workspace:"
tar -xOf /tmp/pack-root/*.tgz package/package.json | grep dsh-context-enhance-sdk
```

也可以在沙盒里用 `dsh_sandbox` 的 `create` / `start` 验证链接安装；根包在本地 profile 里通过
`link:` 安装时，`workspace:^` 由 pnpm 链接到 `packages/sdk`，重新加载插件即可生效。

## 备注

- `release.yml` 由 `dsh-plugin-creator` 模板生成；本仓库把它改成了 workspace 双包发布，仍需保留
  `release:pipeline` 规则要求的要素（`v*` tag 触发、tag 与 `package.json` version 比对、
  `npm publish`、`gh release create`、`concurrency`、`id-token: write`、不按 token 条件跳过步骤）。
- `0.3.0` 是 2026-12-23 自动初始化与 workspace 改造之后的第一个锁步版本：根包与 SDK
  由 tag → `release.yml` 用 OIDC 发布（两包的 Trusted Publisher 均已配置）；0.2.0 的 SDK
  是本地首次引导发布（`--access public --provenance=false`）。
