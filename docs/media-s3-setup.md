# ソクバイ外部媒體儲存設定

每個 Supabase 專案選一個固定的物件前綴。測試環境使用 `sokubuy/staging/`，獨立正式環境使用 `sokubuy/production/`。同一個私有 S3 bucket 可以存放兩者。實際 key 由前綴、既有的 `stallrun-…` 邏輯桶名及原始路徑組成。資料庫與匯出檔繼續使用原始路徑。已存在 Supabase Storage 的檔案沿用原位置，不需回填。

## 1. 準備 AWS 儲存與權限

開啟 S3 Block Public Access，使用 S3 REST origin、Bucket owner enforced 及預設 SSE-S3 加密。以下是 Edge Function 專用 IAM 身分的物件權限。以實際值取代角括號。若每個環境各用一組身分，可進一步把 Resource 縮小到該環境。

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Action": ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"],
    "Resource": "arn:aws:s3:::<BUCKET>/sokubuy/*"
  }]
}
```

HeadObject 使用 GetObject 權限。沒有 ListBucket 權限時，查無物件可能回傳 403，閘道仍會拒絕完成上傳。刪除權限用於未完成的上傳及資料庫確認未被引用的草稿。此身分無權刪除指定的歷史版本。

在 S3 控制台的「Permissions → Cross-origin resource sharing」將下列規則併入既有陣列。瀏覽器自行設定 Content-Length，前端會傳送 Content-Type 、If-None-Match 與預約識別標頭 x-amz-meta-upload-id。

```json
[{
  "AllowedOrigins": [
    "https://skby.app",
    "https://preview.skby.app",
    "https://s.bbeday.cc",
    "https://sokubuy-preview.bbeday.cc",
    "https://*-sokubuy-preview.tongyi.workers.dev",
    "http://localhost:5173"
  ],
  "AllowedMethods": ["PUT", "GET", "HEAD"],
  "AllowedHeaders": ["Content-Type", "Content-Length", "If-None-Match", "x-amz-meta-upload-id"],
  "ExposeHeaders": ["ETag", "Content-Length"],
  "MaxAgeSeconds": 300
}]
```

以儲存管理身分啟用版本控制。下列 PowerShell 指令的變數由部署環境提供。

```powershell
aws s3api put-bucket-versioning --bucket $env:MEDIA_BUCKET_NAME --versioning-configuration Status=Enabled
aws s3api get-bucket-versioning --bucket $env:MEDIA_BUCKET_NAME
```

在 Lifecycle configuration 的 Rules 陣列加入以下規則。現行版本按建立天數分層，舊版本按成為非現行版本後的天數分層。檢查所有既有規則，排除其他涵蓋此前綴的 expiration 與 noncurrent-version expiration。共用 bucket 的 versioning 是桶級設定，CORS 和 lifecycle 的寫入 API 會取代整份設定，套用時須保留其他應用程式的規則。

```json
{
  "ID": "sokubuy-media-tiering",
  "Status": "Enabled",
  "Filter": {"And": {"Prefix": "sokubuy/", "ObjectSizeGreaterThan": 0}},
  "Transitions": [
    {"Days": 60, "StorageClass": "STANDARD_IA"},
    {"Days": 180, "StorageClass": "GLACIER_IR"}
  ],
  "NoncurrentVersionTransitions": [
    {"NoncurrentDays": 60, "StorageClass": "STANDARD_IA"},
    {"NoncurrentDays": 180, "StorageClass": "GLACIER_IR"}
  ]
}
```

明確指定大小篩選器可讓小於 128 KiB 的縮圖也參與分層。儲存與轉層請求仍按 AWS 費率計費。[S3 分層條件](https://docs.aws.amazon.com/AmazonS3/latest/userguide/lifecycle-transition-general-considerations.html)

## 2. 在既有 CloudFront distribution 新增專用行為

1. 在受控工作目錄產生 RSA 2048 金鑰。私鑰只交給 Supabase Secrets，公鑰上傳至 CloudFront 的 Public keys。
   
   ```sh
   openssl genrsa -out media-private.pem 2048
   openssl rsa -in media-private.pem -pubout -out media-public.pem
   ```
2. 建立 Key group 並加入該公鑰。記下 **Public key ID** 給簽名程式，Key group ID 則供 Behavior 選用。
3. 新增指向該 S3 bucket 的 origin。Origin path 留空，使用 Origin Access Control，簽名選 Always。將下列 statement 合併到既有 bucket policy。

   ```json
   {
     "Effect": "Allow",
     "Principal": {"Service": "cloudfront.amazonaws.com"},
     "Action": "s3:GetObject",
     "Resource": "arn:aws:s3:::<BUCKET>/sokubuy/*",
     "Condition": {"StringEquals": {"AWS:SourceArn": "arn:aws:cloudfront::<ACCOUNT_ID>:distribution/<DISTRIBUTION_ID>"}}
   }
   ```
4. 建立 path pattern `sokubuy/*`，排序在其他可匹配的行為之前。選上述 origin、HTTPS only、GET/HEAD/OPTIONS、Restrict viewer access = Yes、Trusted key groups = 上述群組。維持既有 default behavior 與其他路徑的設定。檢查其他 origin path 別名或舊的公開 bucket policy 是否也能取到同一物件。共用 SPA 分配時，請檢查整個 distribution 的 Custom Error Responses，確認未授權存取 `sokubuy/*` 時保留 HTTP 403。若既有規則會回傳 `200 /index.html`，請將 SPA 回退限定於前端路徑，或為媒體使用獨立分配。
5. 建立專用 Response headers policy，開啟 CORS、Origin override，Allow credentials = No，Allow methods = GET/HEAD/OPTIONS，Allow headers = Content-Type，Expose headers = ETag/Content-Length，Max age = 300。Allow origins 加入正式站、固定預覽站、localhost 及各 PR 的完整 HTTPS origin。CloudFront 的萬用字元只能佔據最左邊的完整子網域，因此這裡須逐一填寫 PR origin。把此 policy 僅掛到 `sokubuy/*`。[CloudFront 回應標頭規則](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/understanding-response-headers-policies.html)
6. 發布後，直接取用媒體路徑應被拒絕。有權限的瀏覽器拿到包含 Expires、Signature 與 Key-Pair-Id 的短效網址後應可下載。公鑰輪替時先把新公鑰加入群組，更新 Secrets，等舊網址到期再移除舊公鑰。[CloudFront canned policy](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-creating-signed-url-canned-policy.html)

## 3. 部署到指定 Supabase 專案

先經發布流程套用 `20261201180000_media_objects_s3_foundation.sql`，在同一資料庫執行 `database/verify-media-objects-s3-foundation.sql`。驗證交易會回滾。確認完成後再部署函式與前端。可先在沒有外部儲存 Secrets 的階段驗收 Supabase Storage 路徑。

在儲存庫以外，用密碼管理器建立僅部署者可讀的 UTF-8 dotenv 檔案。範例內皆為占位符。PEM 可以單行保存，將換行記為字面上的 `\n`。不要把 dotenv、PEM 或任何實際值放進 PR、前端環境、終端歷史或工單。

```dotenv
MEDIA_STORAGE_PROVIDER=s3
MEDIA_S3_BUCKET=<BUCKET>
MEDIA_S3_REGION=<AWS_REGION>
MEDIA_S3_ACCESS_KEY_ID=<ACCESS_KEY_ID>
MEDIA_S3_SECRET_ACCESS_KEY=<SECRET_ACCESS_KEY>
MEDIA_S3_KEY_PREFIX=sokubuy/staging/
MEDIA_S3_FORCE_PATH_STYLE=false
MEDIA_S3_UPLOAD_TTL_SECONDS=300
MEDIA_S3_READ_TTL_SECONDS=300
MEDIA_CLOUDFRONT_DOMAIN=<DISTRIBUTION_HOSTNAME>
MEDIA_CLOUDFRONT_KEY_PAIR_ID=<PUBLIC_KEY_ID>
MEDIA_CLOUDFRONT_PRIVATE_KEY_PEM="<PRIVATE_PEM_WITH_ESCAPED_NEWLINES>"
```

設定 `SUPABASE_PROJECT_REF` 為經核對的目標專案，`MEDIA_SECRETS_FILE` 指向受控檔案。函式使用 Supabase 提供的預設 URL、anon key 與 service role key。

```powershell
npx supabase functions deploy media-storage-gateway --project-ref $env:SUPABASE_PROJECT_REF --no-verify-jwt
npx supabase functions deploy customer-portal-demand-images --project-ref $env:SUPABASE_PROJECT_REF --no-verify-jwt
npx supabase functions deploy customer-portal-chat-images --project-ref $env:SUPABASE_PROJECT_REF --no-verify-jwt
npx supabase secrets set --project-ref $env:SUPABASE_PROJECT_REF --env-file $env:MEDIA_SECRETS_FILE
```

成員上傳由 caller JWT 授權。完成前會核對 HEAD 的長度與 MIME。匿名客戶的圖片繼續由函式驗證 multipart、配額與內容。公開告知圖須由當前 portal 或 intake token 取得短效網址。測試時分別選一張舊圖和一張新圖，用管理者、受限成員及分享連結驗收，並用已撤銷的連結確認無法取得新網址。

## 4. 切換至 R2 或直接 S3 讀取

直接 S3 可省略三個 CloudFront 變數。已設過的專案請用下列指令清除，讀取便改由 SigV4 GET 簽名。

```powershell
npx supabase secrets unset MEDIA_CLOUDFRONT_DOMAIN MEDIA_CLOUDFRONT_KEY_PAIR_ID MEDIA_CLOUDFRONT_PRIVATE_KEY_PEM --project-ref $env:SUPABASE_PROJECT_REF
```

R2 使用專用的 Object Read & Write API token，限制到目標 bucket。於 R2 CORS 設定相同的方法與標頭，預覽來源依 R2 支援的格式列出完整 origin。更新外部 dotenv，再執行上一節的 secrets set。

```dotenv
MEDIA_STORAGE_PROVIDER=s3
MEDIA_S3_BUCKET=<R2_BUCKET>
MEDIA_S3_REGION=auto
MEDIA_S3_ENDPOINT=https://<ACCOUNT_ID>.r2.cloudflarestorage.com
MEDIA_S3_FORCE_PATH_STYLE=true
MEDIA_S3_ACCESS_KEY_ID=<R2_ACCESS_KEY_ID>
MEDIA_S3_SECRET_ACCESS_KEY=<R2_SECRET_ACCESS_KEY>
MEDIA_S3_KEY_PREFIX=sokubuy/staging/
```

已有外部物件時，變更端點前須先複製並核對原 key 與位元組，沿用登錄的 bucket 名稱，或另行審查 metadata 遷移。每個專案一次使用一組外部端點。切換 Secrets 本身不會搬移媒體。R2 的保留與儲存分層能力須獨立設定，AWS Versioning 與 Glacier 規則只適用 AWS。切回 AWS 時清除 `MEDIA_S3_ENDPOINT` 並恢復對應區域、身分及前綴。[R2 S3 相容性](https://developers.cloudflare.com/r2/api/s3/api/)
