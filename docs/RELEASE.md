# 发布（Release）

本仓库是 pnpm workspace，发布物有两个 npm 包，**版本各自独立**，由两套 tag 分别触发：

| 触发 tag | 包 | 位置 | 说明 |
|---|---|---|---|
| `sdk-vX.Y.Z` | `@morning-start/dsh-context-enhance-sdk` | `packages/sdk` | 宿主侧运行时库；无 `dsh.bundle`，不带插件行 |
| `plugin-vX.Y.Z` | `@morning-start/dsh-context-enhance` | 仓库根 | DSH 插件 bundle；依赖上面 SDK 的 `^<SDK 版本>` |

`vX.Y.Z` 旧 tag 不再触发发布（只有 `v0.3.0` 是最后一次锁步发布）。

`release.yml` 仍是同一个 workflow 文件，里面拆成 `sdk` / `plugin` 两个 job。npm 的
Trusted Publisher 绑定的是 workflow 文件名（`release.yml`），不是 job 名，所以两个包都
**不需要**到 npm 上重新授权。

## 发版步骤

### SDK

1. 把 `packages/sdk/package.json` 的 `version` 改成新版本 `X.Y.Z`（不需要改根包的版本）。
2. `pnpm install`（确认 workspace 链接正常；通常 lockfile 无需变化）、`pnpm run check` 全部通过。
3. 提交后打 `sdk-v` tag 并推送：

   ```bash
   git tag sdk-vX.Y.Z
   git push origin sdk-vX.Y.Z
   ```

4. GitHub Actions 的 [release.yml](../.github/workflows/release.yml) 由 `sdk-v*` 触发：
   - 校验 tag（去掉 `sdk-v`）等于 `packages/sdk/package.json` 的 `version`；
   - 校验 SDK 包不带 `dsh.bundle` / `dsh.client`（它是库，不是插件）；
   - `pnpm install --frozen-lockfile`、`pnpm test`、`node scripts/check.mjs`；
   - 只在 `packages/sdk` 里 `pnpm pack`，检查 tarball 的 `name` / `version`；
   - `npm publish <tarball> --provenance --access public` 发 SDK（registry 上已存在的
     `name@version` 会跳过）；
   - 创建 / 复用 GitHub Release `sdk-vX.Y.Z`，上传资产 `dsh-context-enhance-sdk.tgz`，并标记
     `--latest=false`（市场入口走 `releases/latest/download/dsh-context-enhance.tgz`，SDK 的
     Release 不能成为 latest）。

### 插件（根包）

1. 确认根包依赖的 SDK 版本已经发布到 npm（先完成上面的 SDK 发布；tag 本身不要求与 SDK
   版本相同，但根 tarball 的实际依赖是 `^<packages/sdk/package.json 的 version>`）。
2. 把根 `package.json` 的 `version` 改成新版本 `X.Y.Z`。
3. `pnpm install`、`pnpm run check` 全部通过。
4. 提交后打 `plugin-v` tag 并推送：

   ```bash
   git tag plugin-vX.Y.Z
   git push origin plugin-vX.Y.Z
   ```

5. `release.yml` 由 `plugin-v*` 触发：
   - 校验 tag（去掉 `plugin-v`）等于根 `package.json` 的 `version`；
   - 校验根包带有 `dsh.bundle.patch`；
   - `pnpm install --frozen-lockfile`、`pnpm test`、`node scripts/check.mjs`；
   - 用 `pnpm pack` 打包根包（会把 `workspace:^` 改写成 `^<SDK 版本>`，**不要用
     `npm pack` / `npm publish` 直接对根目录操作**），并核对 tarball 的 `name` / `version`
     与 SDK 依赖；
   - 等待 `@morning-start/dsh-context-enhance-sdk` 的当前 workspace 版本在 npm 上可取到
     （最多约 5 分钟；没有就会报错并提示先推 `sdk-v<SDK 版本>`）；
   - `npm publish <tarball> --provenance --access public` 发根包（已存在的版本会跳过）；
   - 创建 / 复用 GitHub Release `plugin-vX.Y.Z`，上传资产
     `dsh-context-enhance.tgz`（默认即 latest，市场入口需要它）。

两套 tag 共用固定的 `concurrency: release` 组，同时推送也会串行执行，不会在 npm 的
`latest` / GitHub latest 上互相踩踏。建议仍然**先推 `sdk-v*`，等它的 Release 跑完，再推
`plugin-v*`**。

版本策略注意：根 tarball 的依赖在发包时固定为 `^<当时 SDK 版本>`。SDK 的 patch 升级会被已有
插件的 `^` 范围自动接受；SDK 的 minor / major 升级（0.x 下即改变 `^0.x.y` 兼容范围）需要
重新发一次插件，让根 tarball 的依赖范围指向新 SDK。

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
  重新配置，旧的信任不会跟过来。Trusted Publisher 绑定的是 workflow 文件名，不随 tag 前缀
  变化。
- 本地非 CI 发布（需要 npm 账号具备 2FA / bypass-2FA token）：在 `packages/sdk` 与根目录分别
  `pnpm publish --no-git-checks --access public`（**先 SDK 后根包**；需先 `NPM_TOKEN` 登录
  并显式指定 `--registry=https://registry.npmjs.org`）。

## 发布前的本地自检

```bash
pnpm install
pnpm run check
# 看两个 tarball 的内容（不会发布）
mkdir -p /tmp/pack-sdk /tmp/pack-root
(cd packages/sdk && pnpm pack --pack-destination /tmp/pack-sdk)
pnpm pack --pack-destination /tmp/pack-root
# 根 tarball 的 package.json 中依赖必须是 "^<SDK 版本>"，不能出现 "workspace:"
tar -xOf /tmp/pack-root/*.tgz package/package.json | grep dsh-context-enhance-sdk
```

也可以在沙盒里用 `dsh_sandbox` 的 `create` / `start` 验证链接安装；根包在本地 profile 里通过
`link:` 安装时，`workspace:^` 由 pnpm 链接到 `packages/sdk`，重新加载插件即可生效。

## 备注

- `release.yml` 由 `dsh-plugin-creator` 模板生成；本仓库把它改成了两套 tag 的 workspace 双包
  发布，仍需保留 `release:pipeline` 规则要求的要素（`v*` 匹配的 tag 触发、tag 与
  `package.json` version 比对、`npm publish`、`gh release create`、固定 `concurrency`、
  `id-token: write`、不按 token 条件跳过步骤）。
- `0.3.0` 是 2026-12-23 自动初始化与 workspace 改造之后的第一个锁步版本，也是最后一个
  `vX.Y.Z` tag；之后的 SDK 用 `sdk-v*`、插件用 `plugin-v*` 分别发布。0.2.0 的 SDK 是本地首次
  引导发布（`--access public --provenance=false`）。
