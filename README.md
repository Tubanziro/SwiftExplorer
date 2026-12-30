# SwiftExplorer

Tablacus Explorer の代わりとなる、軽量・高速な Windows 向けマルチペイン ファイルエクスプローラー（Rust + Win32 API + Tauri v2 + React）。

## 主な機能

- **高速なファイル列挙＆仮想スクロール**: Win32 `FindFirstFileExW` (`FindExInfoBasic` + `FIND_FIRST_EX_LARGE_FETCH`) と `@tanstack/react-virtual` により、大量ファイルのフォルダでも軽快に動作
- **フォルダサイズの非同期表示**: Rust + Rayon による並列走査＆キャッシュ（シンボリックリンク/ジャンクション回避、OneDrive等のクラウドファイル自動ダウンロード防止対応）。サイズ列ソート・相対サイズバー表示対応
- **画面の最大4分割**: `1画面` / `左右2分割` / `上下2分割` / `4分割 (2×2)`（`Ctrl+1〜4`）
- **タブのピン止め**: 左端に固定表示し、誤閉じや重複一括削除から保護
- **タブグループの作成**: 名前・8色カラー・折りたたみ/展開・グループ単位でのタブ一括操作
- **重複しているタブの一括削除**: 表示中の全ペイン横断またはペイン単位で同じパスの重複タブを一括削除（重複件数をリアルタイムバッジ表示、ピン止めタブ保護）
- **マウスジェスチャ**: 右ボタンドラッグで軌跡トレイル＆HUD表示付きジェスチャを実行（設定画面からパターン・感度・アクションを自由に変更可能）
- **基本エクスプローラー操作**: パンくず＆直接入力アドレスバー、インクリメンタル絞り込み、コピー/切り取り/貼り付け、ドラッグ＆ドロップ移動/コピー、インラインリネーム (`F2`)、ゴミ箱削除/完全削除、リアルタイム自動更新、セッション自動保存・復元

## 起動・ビルド方法

### 開発モードで起動
```powershell
cd D:\Programs\SwiftExplorer
npm run tauri:dev
```

### リリース実行ファイル（`.exe`）をビルド
```powershell
cd D:\Programs\SwiftExplorer
npm run tauri build -- --no-bundle
```
生成された実行ファイル: `D:\Programs\SwiftExplorer\src-tauri\target\release\swift-explorer.exe`
