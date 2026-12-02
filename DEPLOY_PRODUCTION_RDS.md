# Hướng Dẫn Triển Khai Production (Amazon RDS for MySQL 8.0) — POkermon v1.3.0

Bản build này kết nối trực tiếp **Amazon RDS for MySQL 8.0** (không chạy container MySQL cục bộ).

---

## Bước 1: Chạy DB Script trên Amazon RDS

Chọn **1 trong 2** script trong thư mục `sql/`:

- **Nếu RDS đã có dữ liệu (khuyến nghị — chạy an toàn nhiều lần, không mất dữ liệu):**
  ```bash
  mysql -h <RDS_ENDPOINT> -P 3306 -u <RDS_USER> -p --ssl-mode=REQUIRED < sql/migration_prod_rds.sql
  ```
- **Nếu RDS hoàn toàn mới:**
  ```bash
  mysql -h <RDS_ENDPOINT> -P 3306 -u <RDS_USER> -p --ssl-mode=REQUIRED < sql/schema.sql
  ```

---

## Bước 2: Cấu hình biến môi trường Production

```bash
cp .env.production.example .env
nano .env
```

Điền đúng thông số RDS của bạn:
```env
DB_DRIVER=mysql
MYSQL_HOST=<your-rds-endpoint>.rds.amazonaws.com
MYSQL_PORT=3306
MYSQL_DATABASE=pokermon
MYSQL_USER=pokermon_app
MYSQL_PASSWORD=<STRONG_PASSWORD>
MYSQL_SSL=true
ADMIN_USERNAME=admin
ADMIN_PASSWORD=<STRONG_ADMIN_PASSWORD>
```

> **Lưu ý Security Group:** Cho phép inbound TCP `3306` từ Security Group của EC2 / ECS / App Runner tới RDS.

---

## Bước 3: Build & Khởi Chạy Production

### Cách A — Docker Compose (App + Nginx Reverse Proxy cho SSE)
```bash
docker compose up -d --build
```

Kiểm tra trạng thái & kết nối RDS:
```bash
docker compose ps
curl -s http://localhost/health
```
Kết quả kỳ vọng: `{"status":"ok","dbDriver":"mysql",...}`.

### Cách B — Chạy trực tiếp bằng Node.js (EC2 / PM2)
```bash
npm install --omit=dev
NODE_ENV=production node server.js
```

### Cách C — Build Docker Image đẩy lên AWS ECR (ECS Fargate / App Runner)
```bash
docker build -t pokermon-app:1.3.0 .
docker tag pokermon-app:1.3.0 <ACCOUNT_ID>.dkr.ecr.<REGION>.amazonaws.com/pokermon-app:1.3.0
docker push <ACCOUNT_ID>.dkr.ecr.<REGION>.amazonaws.com/pokermon-app:1.3.0
```
