# 从私有仓库恢复迁出基线

迁移材料属于 Ton-yi/sokubuy。待导入源码为 StallRun v0.1.106，包含 116 个提交。基线提交为 `b7a4c23be6d55445beb542f2ed57f0f3d93aa13f`，源码树为 `625a432d1530ee55dade56d464e96859a6fa4226`。

## 运行导入

已安装 Node.js 24 与 Git for Windows，并已在 Git Credential Manager 登录有权写入该仓库的账号时，可在 PowerShell 执行以下命令。

```powershell
git clone --branch sites-transfer-20261119 https://github.com/Ton-yi/sokubuy.git sokubuy-transfer
cd sokubuy-transfer
node migration/import-sites-baseline.mjs
```

已经解压迁移材料的情况下，直接在材料所在目录运行 `node migration/import-sites-baseline.mjs` 即可。也可执行 `.\migration\Import-SitesBaseline.ps1`。如 Git 弹出登录窗口，使用可访问该私有仓库的 GitHub 账号登录。

程序核验完整包的 SHA-256 后创建 `sites-baseline` 分支与 `sites-baseline-v0.1.106` 标签。两者都指向迁出前的原提交。随后它会从 GitHub 新检出基线，核对文件树、747 个已跟踪文件、116 个提交，并执行 Git 对象完整性检查。运行前后会比较原有 `main` 的提交。重复运行可再次验证结果。

源码分支或标签若已有不同提交，程序会停下并报告具体引用。迁移收到的完整包或以 `.part000` 开头的有序分片应与脚本放在同一目录，包的 SHA-256 为 `21c04f320c9126b03940c0295ae590c6ba1a7979fe8fdf72222ae105e2b5bc4e`。

## 独立检出原版

```powershell
git clone --branch sites-baseline https://github.com/Ton-yi/sokubuy.git sokubuy-v0.1.106
cd sokubuy-v0.1.106
git rev-parse HEAD
git fsck --full
```

此分支保留迁出时的旧开发说明和 staging 配置。Git 仓库保存源码、迁移文件和历史，在线活动数据、私有图片和登录用户仍属于原 Supabase 项目。
