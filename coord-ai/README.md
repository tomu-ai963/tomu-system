# Coord AI

手持ちの服・小物の写真をアップロードし、シチュエーションを指定するとAIがコーディネートをアドバイスするWebアプリ。  
とむSYSTEM Standard プラン以上で利用可能。

## ファイル構成

```
coord-ai/
├── index.html          # フロントエンド（HTML/CSS/JS 完結）
├── worker.js / worker-addition.js  # 以前の下書き（未使用）
└── README.md           # このファイル
```

---

## GitHub Pages へのデプロイ

```bash
git add coord-ai/index.html
git commit -m "feat: add Coord AI"
git push origin main
```

公開URL: `https://tomu-ai963.github.io/tomu-system/coord-ai/`

---

## Worker

処理は `worker/routes/coord-ai.js`、振り分けは `tomu_system_worker.js`。モデルは `worker/lib/anthropic.js` の `SONNET_MODEL`（Standard アプリ共通）。
デプロイはリポジトリ直下で `npx wrangler deploy`。

`worker.js` と `worker-addition.js` は以前の下書きで、使っていない。

---

## 動作確認

### 自動テスト

```bash
node --test "tests/worker/*.test.mjs"
```

### フロントエンドの確認

1. `https://tomu-ai963.github.io/tomu-system/coord-ai/` を開く
2. Standard 以上のプランのアカウントでログイン
3. 服の写真を1枚以上アップロード
4. シチュエーションを選択または入力
5. 「コーディネートを相談する」をタップ → アドバイスが表示されれば成功

---

## API 仕様

**エンドポイント:** `POST /coord-ai`（`Authorization: Bearer` のセッションと Standard 以上のプランが必要。写真は最大10枚）

**リクエスト:**
```json
{
  "images": [
    {
      "category": "tops",
      "data": "<base64（プレフィックスなし）>",
      "mediaType": "image/jpeg"
    }
  ],
  "situation": "デート（ちょっとおしゃれ）",
  "season": "春",
  "weather": "晴れ"
}
```

**レスポンス:**
```json
{
  "advice": "マークダウン形式のアドバイステキスト"
}
```
