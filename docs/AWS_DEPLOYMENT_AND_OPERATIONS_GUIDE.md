# ♠️ Hướng Dẫn Triển Khai & Vận Hành POkermon Trên AWS Cloud
> **Dành cho:** Software Engineer & DevOps Engineer  
> **Ứng dụng:** POkermon - Web Game Poker Texas Hold'em 2D Persistent Multiplayer  
> **Phiên bản tài liệu:** v1.0.0  

---

## 1. Tổng Quan Kiến Trúc Hệ Thống (Architecture Overview)

Ứng dụng **POkermon** là một ứng dụng web game thời gian thực (Real-time Multiplayer Web Game) được xây dựng trên nền tảng **Node.js (ES Modules)**, không phụ thuộc thư viện ngoài (Zero-dependency), sử dụng giao thức **HTTP REST** kết hợp **Server-Sent Events (SSE)** để đồng bộ ván bài thời gian thực giữa các người chơi.

### 1.1 Sơ Đồ Kiến Trúc Chuẩn Trên AWS (ECS Fargate + ALB)

```mermaid
flowchart TD
    User["Người chơi / Trình duyệt Web"] --> Route53["Amazon Route 53 (DNS)"]
    Route53 --> CloudFront["AWS CloudFront (CDN - Tùy chọn)"]
    CloudFront --> ALB["Application Load Balancer (ALB)"]
    Route53 -.-> ALB
    
    subgraph VPC ["AWS Virtual Private Cloud (VPC)"]
        subgraph PublicSubnets ["Public Subnets"]
            ALB
        end
        
        subgraph PrivateSubnets ["Private Subnets"]
            subgraph ECSCluster ["Amazon ECS Cluster (Fargate)"]
                Task1["ECS Task 1: pokermon-app (Port 3000)"]
                Task2["ECS Task 2: pokermon-app (Port 3000)"]
            end
        end
    end

    subgraph Monitoring ["Giám sát & Quản trị"]
        CloudWatch["Amazon CloudWatch (Logs & Metrics)"]
        ECR["Amazon ECR (Container Registry)"]
    end

    Task1 --> CloudWatch
    Task2 --> CloudWatch
    ECR --> Task1
    ECR --> Task2
    ALB -->|"Sticky Session (Cookie)"| Task1
    ALB -->|"Sticky Session (Cookie)"| Task2
```

### 1.2 Đặc Điểm Kỹ Thuật DevOps Cần Lưu Ý

> [!IMPORTANT]
> **2 đặc tính cốt lõi của ứng dụng ảnh hưởng đến thiết kế hạ tầng:**
> 1. **Server-Sent Events (SSE - `text/event-stream`):** Kết nối HTTP một chiều liên tục (Persistent connection) từ server tới client. Mọi tầng proxy trung gian (ALB, Nginx, CloudFront) **BẮT BUỘC phải tắt tính năng buffer response** (`proxy_buffering off`), nếu không client sẽ không nhận được dữ liệu thời gian thực.
> 2. **Trạng thái phòng chơi trong bộ nhớ (In-memory Game State):** Hiện tại trạng thái ván bài và bàn chơi được lưu trữ trong bộ nhớ tiến trình Node.js (`PokerRoom`). Do đó, khi triển khai nhiều container (Horizontal Scaling), phải bật **Sticky Sessions** trên Load Balancer để người chơi trong cùng một bàn luôn kết nối đến đúng container quản lý bàn đó.

---

## 2. Chuẩn Bị Artifacts & Containerization (Docker)

Mã nguồn dự án đã được tích hợp đầy đủ các file cấu hình phục vụ đóng gói và chạy thử nghiệm:

* [Dockerfile](file:///c:/Users/Avenger/IdeaProjects/POkermon/Dockerfile): Multi-stage / Minimal Alpine image, chạy dưới quyền non-root user `node`.
* [docker-compose.yml](file:///c:/Users/Avenger/IdeaProjects/POkermon/docker-compose.yml): Cấu hình chạy thử nghiệm app và Nginx proxy cục bộ.
* [nginx.conf](file:///c:/Users/Avenger/IdeaProjects/POkermon/nginx/nginx.conf): Cấu hình Nginx tối ưu riêng cho kết nối SSE (`proxy_buffering off`).
* [task-definition.json](file:///c:/Users/Avenger/IdeaProjects/POkermon/.aws/task-definition.json): Template định nghĩa ECS Task Definition.
* [deploy-aws.yml](file:///c:/Users/Avenger/IdeaProjects/POkermon/.github/workflows/deploy-aws.yml): Pipeline CI/CD tự động bằng GitHub Actions.

---

## 3. Lựa Chọn Phương Án Triển Khai Trên AWS

Tùy theo quy mô và ngân sách dự án, DevOps có 3 phương án lựa chọn:

| Tiêu chí | Phương án 1: ECS Fargate + ALB *(Khuyên dùng)* | Phương án 2: Single EC2 (Docker / PM2) | Phương án 3: AWS App Runner |
| :--- | :--- | :--- | :--- |
| **Độ phức tạp** | Trung bình (Chuẩn Enterprise) | Thấp (Dễ cấu hình) | Rất thấp (Serverless container hoàn toàn managed) |
| **Quản trị OS** | Không (Serverless container) | Có (Cần vá lỗi Linux) | Không |
| **Khả năng mở rộng** | Rất cao (Tự động scale task) | Giới hạn theo size EC2 | Tự động (nhưng không có Sticky Sessions — giữ Max=1 cho SSE) |
| **Hỗ trợ SSE** | Rất tốt (Cần cấu hình ALB timeout) | Rất tốt (Nginx cấu hình tự do) | Tốt (bắt buộc tăng Request Timeout lên 3600s) |
| **Chi phí ước tính** | ~\$35 - \$50 / tháng (ALB + Fargate) | ~\$5 - \$15 / tháng (t4g.small/micro) | ~\$15 - \$25 / tháng (1 instance, pay-as-you-go) |

---

## 4. Hướng Dẫn Triển Khai: Phương Án 1 (AWS ECS Fargate + ALB)

Đây là phương án chuẩn Production đảm bảo tính bảo mật (container nằm trong Private Subnet), tự động hồi phục khi container gặp lỗi và dễ dàng tích hợp CI/CD.

### Bước 4.1: Tạo Amazon ECR Repository & Push Docker Image

```powershell
# 1. Đặt biến môi trường
$AWS_REGION = "ap-southeast-1"
$AWS_ACCOUNT_ID = (aws sts get-caller-identity --query Account --output text).Trim()
$ECR_REPO = "pokermon-web-game"

# 2. Tạo ECR Repository
aws ecr create-repository `
    --repository-name $ECR_REPO `
    --region $AWS_REGION `
    --image-scanning-configuration scanOnPush=true

# 3. Đăng nhập Docker vào ECR
(aws ecr get-login-password --region $AWS_REGION) | docker login --username AWS --password-stdin "$AWS_ACCOUNT_ID.dkr.ecr.$AWS_REGION.amazonaws.com"

# 4. Build và Push Docker Image
docker build -t "${ECR_REPO}:latest" .
docker tag "${ECR_REPO}:latest" "$AWS_ACCOUNT_ID.dkr.ecr.$AWS_REGION.amazonaws.com/${ECR_REPO}:latest"
docker push "$AWS_ACCOUNT_ID.dkr.ecr.$AWS_REGION.amazonaws.com/${ECR_REPO}:latest"
```

### Bước 4.2: Cấu Hình Application Load Balancer (ALB) Cho SSE

1. **Tạo Target Group:**
   * **Target Type:** IP (bắt buộc cho ECS Fargate mạng `awsvpc`).
   * **Protocol / Port:** `HTTP:3000`.
   * **Health Check Path:** `/health` *(mã trả về 200, interval 15s, timeout 5s, healthy threshold 2)*.
2. **Cấu hình Sticky Sessions (Quan trọng):**
   * Vào **Target Group Attributes** $\to$ **Edit attributes**.
   * Bật **Stickiness** $\to$ Type: **Load balancer generated cookie** (`lb_cookie`).
   * Thời gian sống (Duration): `1 day` (86400s) hoặc `4 hours`.
3. **Cấu hình ALB Idle Timeout:**
   * Vào **ALB Attributes** $\to$ **Edit attributes**.
   * Tăng **Idle timeout** từ `60 seconds` lên `300 seconds` (hoặc `600 seconds`) để ngăn chặn việc ngắt kết nối SSE giữa chừng. *(Lưu ý: Server của chúng ta đã gửi heartbeat `:ping\n\n` mỗi 15 giây để tự động giữ kết nối)*.
4. **Cấu hình Listener:**
   * Listener `HTTP 80`: Chuyển hướng tự động sang `HTTPS 443` (Redirect 301).
   * Listener `HTTPS 443`: Gắn chứng chỉ SSL miễn phí từ **AWS Certificate Manager (ACM)** và chuyển tiếp lưu lượng (Forward) tới Target Group.

### Bước 4.3: Tạo ECS Cluster & Fargate Service

```powershell
# 1. Tạo Log Group trên CloudWatch
aws logs create-log-group --log-group-name /ecs/pokermon-app --region $AWS_REGION

# 2. Tạo ECS Cluster
aws ecs create-cluster --cluster-name pokermon-cluster --region $AWS_REGION

# 3. Đăng ký Task Definition
# Thay thế Account ID trong file .aws/task-definition.json trước khi chạy lệnh
aws ecs register-task-definition `
    --cli-input-json file://.aws/task-definition.json `
    --region $AWS_REGION

# 4. Tạo ECS Service
aws ecs create-service `
    --cluster pokermon-cluster `
    --service-name pokermon-service `
    --task-definition pokermon-task `
    --desired-count 2 `
    --launch-type FARGATE `
    --platform-version LATEST `
    --network-configuration 'awsvpcConfiguration={subnets=[subnet-xxxx,subnet-yyyy],securityGroups=[sg-zzzz],assignPublicIp=ENABLED}' `
    --load-balancers 'targetGroupArn=arn:aws:elasticloadbalancing:...,containerName=pokermon-app,containerPort=3000' `
    --region $AWS_REGION
```

---

## 5. Hướng Dẫn Triển Khai: Phương Án 2 (Single EC2 với Nginx & Docker)

Phù hợp cho môi trường Staging / Dev hoặc Production tiết kiệm chi phí tối đa (chỉ tốn ~\$5/tháng với instance `t4g.micro` hoặc `t3.micro`).

### Bước 5.1: Khởi Tạo Instance & Cấu Hình Security Group

* **AMI:** Ubuntu Server 24.04 LTS (HVM) hoặc Amazon Linux 2023.
* **Instance Type:** `t4g.small` (ARM Graviton) hoặc `t3.small`.
* **Inbound Security Group Rules:**
  * Port 22 (SSH): Chỉ cho phép IP của bạn (`My IP`).
  * Port 80 (HTTP): `0.0.0.0/0`.
  * Port 443 (HTTPS): `0.0.0.0/0`.

### Bước 5.2: Cài Đặt Docker & Chạy Ứng Dụng

Kết nối SSH vào máy chủ EC2 từ Windows PowerShell:

```powershell
# Kết nối SSH từ PowerShell vào máy chủ EC2 Ubuntu
ssh -i "C:\path\to\your-key.pem" ubuntu@<EC2_PUBLIC_IP>

ssh -i "C:\Users\Avenger\IdeaProjects\POkermon\pokermon.pem" ec2-user@ec2-47-129-14-109.ap-southeast-1.compute.amazonaws.com
Lưu ý cấp quyền cho file  pokermon.pem bằng;
icacls.exe "C:\Users\Avenger\IdeaProjects\POkermon\pokermon.pem" /reset
icacls.exe "C:\Users\Avenger\IdeaProjects\POkermon\pokermon.pem" /grant:r "$($env:username):(r)"
icacls.exe "C:\Users\Avenger\IdeaProjects\POkermon\pokermon.pem" /inheritance:r


ssh -i "pokermon.pem" ec2-user@ec2-47-129-14-109.ap-southeast-1.compute.amazonaws.com
ssh -i "pokermon.pem" ubuntu@ec2-13-214-199-198.ap-southeast-1.compute.amazonaws.com
```

Sau khi đã đăng nhập vào terminal của máy chủ EC2 (Ubuntu), thực hiện các lệnh Linux sau:

```bash
# 1. Cập nhật hệ thống và cài đặt Docker & Docker Compose
sudo apt-get update && sudo apt-get install -y docker.io docker-compose git

# 2. Thêm quyền cho user hiện tại
sudo usermod -aG docker $USER
newgrp docker

# 3. Clone source code
git clone <URL_REPO_CUA_BAN> pokermon
cd pokermon

git clone https://github.com/thanhvu1995-vnmax/pokermon.git pokermon


845090875966.dkr.ecr.ap-southeast-1.amazonaws.com/pokermon-web-game

# 4. Khởi chạy toàn bộ hệ thống bằng Docker Compose (App + Nginx
cd pokermon/
docker-compose up -d --build

# 5. Kiểm tra container hoạt động
docker ps
curl http://localhost/health
```

> [!TIP]
> **Chạy thử nghiệm Docker Compose trực tiếp trên Windows PowerShell (Local Test):**
> Nếu muốn chạy thử cụm Docker Compose trực tiếp trên máy Windows của bạn (yêu cầu cài Docker Desktop):
> ```powershell
> docker compose up -d --build
> docker ps
> curl.exe http://localhost/health
> # Hoặc dùng: (Invoke-RestMethod -Uri "http://localhost/health")
> ```

### Bước 5.3: Cài Đặt SSL Miễn Phí Với Certbot (Let's Encrypt)

Thực hiện trực tiếp trên terminal SSH của máy chủ EC2:

```bash
# Cài đặt Certbot và lấy chứng chỉ tự động cho Domain của bạn
sudo apt-get install -y certbot python3-certbot-nginx
sudo certbot --nginx -d your-poker-domain.com
```

---

IP Tĩnh 13.215.138.117

## 6. Hướng Dẫn Triển Khai: Phương Án 3 (AWS App Runner)

AWS App Runner là dịch vụ **serverless container** hoàn toàn được quản lý bởi AWS. Phù hợp cho nhóm nhỏ, indie developer hoặc giai đoạn MVP khi muốn triển khai nhanh mà không cần cấu hình VPC, ALB hay ECS Cluster. App Runner tự động build, deploy, scale và vận hành container.

> [!WARNING]
> **Đặc tính kỹ thuật sống còn của App Runner với kết nối SSE:**
> 1. **Giới hạn cứng Timeout 120 giây (Hard limit 120s):** App Runner mặc định ngắt mọi HTTP connection sau 120 giây kể cả khi SSE đang truyền dữ liệu. Tuy nhiên, client POkermon dùng chuẩn HTML5 `EventSource` với cơ chế tự động kết nối lại (Auto-reconnect sau 1-3 giây) và server lưu session theo `userId` nên người chơi sẽ không bị gián đoạn hay mất ghế ngồi.
> 2. **Không có Sticky Sessions:** Vì App Runner chưa hỗ trợ Load Balancer Sticky Sessions (`lb_cookie`), nếu scale ra nhiều instance, lượt reconnect có thể rơi vào container khác gây phân mảnh trạng thái bàn đấu. **Khuyến nghị cấu hình:** Đặt **Min size = 1 và Max size = 1** (Single Instance) trong giai đoạn MVP. (Khi cần scale đa container, hãy chuyển sang Phương án 1 ECS Fargate + ALB).

### Bước 6.1: Tạo ECR Repository & Push Docker Image

Thực hiện giống Bước 4.1 (đẩy image lên ECR bằng PowerShell):

```powershell
$AWS_REGION = "ap-southeast-1"
$AWS_ACCOUNT_ID = (aws sts get-caller-identity --query Account --output text).Trim()
$ECR_REPO = "pokermon-web-game"

# Tạo ECR Repository (bỏ qua nếu đã tạo)
aws ecr create-repository `
    --repository-name $ECR_REPO `
    --region $AWS_REGION `
    --image-scanning-configuration scanOnPush=true

# Đăng nhập Docker vào ECR
(aws ecr get-login-password --region $AWS_REGION) | docker login --username AWS --password-stdin "$AWS_ACCOUNT_ID.dkr.ecr.$AWS_REGION.amazonaws.com"

# Build và Push Docker Image
docker build -t "${ECR_REPO}:latest" .
docker tag "${ECR_REPO}:latest" "$AWS_ACCOUNT_ID.dkr.ecr.$AWS_REGION.amazonaws.com/${ECR_REPO}:latest"
docker push "$AWS_ACCOUNT_ID.dkr.ecr.$AWS_REGION.amazonaws.com/${ECR_REPO}:latest"
```

### Bước 6.2: Tạo IAM Role Cho App Runner

App Runner cần quyền pull image từ ECR:

```powershell
# 1. Tạo trust policy document bằng PowerShell Here-String
@"
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": {
        "Service": "build.apprunner.amazonaws.com"
      },
      "Action": "sts:AssumeRole"
    }
  ]
}
"@ | Out-File -FilePath apprunner-trust-policy.json -Encoding utf8

Hoặc "# @'
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": {
        "Service": "://amazonaws.com"
      },
      "Action": "sts:AssumeRole"
    }
  ]
}
'@ | Set-Content -Path apprunner-trust-policy.json -Encoding UTF8
"

Hoặc tạo file .json với định dạng sau;

{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": {
        "Service": "build.apprunner.amazonaws.com"
      },
      "Action": "sts:AssumeRole"
    }
  ]
}


# 2. Tạo IAM Role
aws iam create-role `
    --role-name AppRunnerECRAccessRole `
    --assume-role-policy-document file://apprunner-trust-policy.json
	
Chạy bằng power shell: "aws iam create-role --role-name AppRunnerECRAccessRole --assume-role-policy-document file://apprunner-trust-policy.json"

# 3. Gắn policy cho phép pull ECR
aws iam attach-role-policy --role-name AppRunnerECRAccessRole --policy-arn arn:aws:iam::aws:policy/service-role/AWSAppRunnerServicePolicyForECRAccess

# Lấy ARN của role vừa tạo
(aws iam get-role --role-name AppRunnerECRAccessRole --query 'Role.Arn' --output text).Trim()
```
--arn:aws:iam::845090875966:role/AppRunnerECRAccessRole
### Bước 6.3: Tạo App Runner Service (AWS Console)

Cách nhanh nhất là dùng AWS Console:

1. Mở **AWS Console** → tìm kiếm **App Runner** → chọn **"Create service"**.
2. **Source:**
   * Source type: **Container registry** → Provider: **Amazon ECR**.
   * Container image URI: `<ACCOUNT_ID>.dkr.ecr.ap-southeast-1.amazonaws.com/pokermon-web-game:latest`.
   * Deployment trigger: **Automatic** (tự động deploy khi push image mới).
   * ECR access role: Chọn `AppRunnerECRAccessRole` vừa tạo.
3. **Configure service:**
   * Service name: `pokermon-app-runner`.
   * Virtual CPU: **1 vCPU** | Virtual memory: **2 GB**.
   * Port: **3000**.
   * Environment variable: `NODE_ENV` = `production`.
4. **Auto scaling:**
   * Min size: **1** | Max size: **1** *(giữ 1 instance để tránh phân tán trạng thái in-memory SSE)*.
   * Max concurrency: **100**.
5. **Health check:**
   * Protocol: **HTTP** | Path: `/health` | Interval: **10s** | Timeout: **5s** | Healthy threshold: **1** | Unhealthy threshold: **3**.
6. **Request timeout (quan trọng!):**
   * Chọn **"Configure service"** → tìm **"Request timeout"** → đặt thành **`3600`** giây (tối đa) để SSE không bị ngắt.
7. Click **"Create & deploy"** và chờ khoảng 3–5 phút.

### Bước 6.3 (Thay thế): Tạo App Runner Service bằng AWS CLI trên Windows PowerShell

```powershell
$ACCESS_ROLE_ARN = (aws iam get-role `
    --role-name AppRunnerECRAccessRole `
    --query 'Role.Arn' --output text).Trim()

$IMAGE_URI = "$AWS_ACCOUNT_ID.dkr.ecr.$AWS_REGION.amazonaws.com/${ECR_REPO}:latest"

$AUTO_SCALING_ARN = (aws apprunner list-auto-scaling-configurations `
    --query 'AutoScalingConfigurationSummaryList[0].AutoScalingConfigurationArn' `
    --output text `
    --region $AWS_REGION).Trim()

# Tạo file cấu hình source JSON (khuyên dùng trên Windows để tránh lỗi escape ký tự JSON trên PowerShell)
@"
{
  "ImageRepository": {
    "ImageIdentifier": "$IMAGE_URI",
    "ImageConfiguration": {
      "Port": "3000",
      "RuntimeEnvironmentVariables": {
        "NODE_ENV": "production"
      }
    },
    "ImageRepositoryType": "ECR"
  },
  "AutoDeploymentsEnabled": true,
  "AuthenticationConfiguration": {
    "AccessRoleArn": "$ACCESS_ROLE_ARN"
  }
}
"@ | Out-File -FilePath apprunner-source-config.json -Encoding utf8

# Tạo App Runner Service
aws apprunner create-service `
    --service-name pokermon-app-runner `
    --source-configuration file://apprunner-source-config.json `
    --instance-configuration "Cpu=1024,Memory=2048" `
    --health-check-configuration "Protocol=HTTP,Path=/health,Interval=10,Timeout=5,HealthyThreshold=1,UnhealthyThreshold=3" `
    --auto-scaling-configuration-arn $AUTO_SCALING_ARN `
    --region $AWS_REGION
```

### Bước 6.4: Lấy URL Và Kiểm Tra

```powershell
# 1. Lấy Service ARN
$SERVICE_ARN = (aws apprunner list-services `
    --query "ServiceSummaryList[?ServiceName=='pokermon-app-runner'].ServiceArn" `
    --output text `
    --region $AWS_REGION).Trim()

# 2. Lấy URL của service (dạng: https://xxxxxxxx.ap-southeast-1.awsapprunner.com)
$SERVICE_URL = (aws apprunner describe-service `
    --service-arn $SERVICE_ARN `
    --region $AWS_REGION `
    --query 'Service.ServiceUrl' `
    --output text).Trim()

Write-Output "Service URL: https://$SERVICE_URL"

# 3. Kiểm tra health check
curl.exe "https://$SERVICE_URL/health"
# Hoặc dùng lệnh PowerShell:
# (Invoke-RestMethod -Uri "https://$SERVICE_URL/health")
```

App Runner tự cấp HTTPS với domain `*.awsapprunner.com`. Để dùng domain tùy chỉnh:

1. Vào **App Runner service** → tab **"Custom domains"** → **"Link domain"**.
2. Nhập domain của bạn (vd: `poker.yourdomain.com`).
3. App Runner sẽ cung cấp các bản ghi **CNAME** để thêm vào Route 53 hoặc DNS provider.
4. ACM certificate được cấp **tự động** — không cần cấu hình thủ công.

### Bước 6.5: Cập Nhật & Triển Khai Phiên Bản Mới

```powershell
# Build image mới, push lên ECR — App Runner tự động detect và deploy
docker build -t "${ECR_REPO}:latest" .
docker tag "${ECR_REPO}:latest" "${AWS_ACCOUNT_ID}.dkr.ecr.${AWS_REGION}.amazonaws.com/${ECR_REPO}:latest"
docker push "${AWS_ACCOUNT_ID}.dkr.ecr.${AWS_REGION}.amazonaws.com/${ECR_REPO}:latest"

# (Tùy chọn) Trigger deploy thủ công (sử dụng $SERVICE_ARN đã lấy ở Bước 6.4)
aws apprunner start-deployment `
    --service-arn $SERVICE_ARN `
    --region $AWS_REGION
```

### So Sánh Chi Tiết: App Runner vs ECS Fargate vs EC2

| Tiêu chí | App Runner | ECS Fargate + ALB | EC2 Single |
| :--- | :--- | :--- | :--- |
| **Thời gian setup** | ~10 phút | ~45 phút | ~20 phút |
| **Sticky Sessions** | ❌ Không hỗ trợ | ✅ Có (lb_cookie) | ✅ Có (Nginx) |
| **SSE Timeout tối đa** | 3600s | Không giới hạn (ALB 4000s) | Không giới hạn |
| **Scale to zero** | ❌ Min 1 instance | ❌ Min 1 task | ❌ Instance luôn chạy |
| **Custom VPC** | ✅ Hỗ trợ (tùy chọn) | ✅ Bắt buộc | ✅ Bắt buộc |
| **Chi phí ước tính** | ~\$15–\$25/tháng (1 instance) | ~\$35–\$50/tháng | ~\$5–\$15/tháng |
| **Phù hợp** | MVP / Demo nhanh | Production chuẩn | Dev / Budget |

---

## 7. Triển Khai Cơ Sở Dữ Liệu MySQL Trên AWS Cloud (Amazon RDS for MySQL)

Ứng dụng **POkermon** sử dụng MySQL 8.0 (adapter `db-mysql.js` với `mysql2/promise` connection pool và schema chuẩn tại [sql/schema.sql](file:///c:/Users/Avenger/IdeaProjects/POkermon/sql/schema.sql)) để lưu trữ bền vững:
* Bảng `users`: Tài khoản, mật khẩu băm `scrypt` + salt riêng, avatar emoji (`utf8mb4`), số dư chips, thống kê ván thắng/thua & giải đấu.
* Bảng `sessions`: Phiên đăng nhập có hạn sử dụng (SHA-256 token hash).
* Bảng `tournaments` & `tournament_participants`: Lịch sử toàn bộ các giải đấu Tournament (52 lá & Short Deck 36 lá), nhà vô địch và bảng xếp hạng từng người chơi.

> [!IMPORTANT]
> **Nguyên tắc bảo mật mạng bắt buộc cho Amazon RDS:**
> * **KHÔNG BAO GIỜ** bật `Publicly accessible = Yes` cho RDS trên Production.
> * Đặt Amazon RDS trong **Private DB Subnets** (ít nhất 2 Availability Zones).
> * Security Group của RDS (`sg-pokermon-rds`) chỉ mở cổng **`3306`** (Inbound TCP) từ **Security Group của ứng dụng** (`sg-pokermon-ecs` / `sg-pokermon-ec2` / `sg-pokermon-apprunner-vpc`).
> * Bật mã hóa đường truyền **TLS/SSL** (`MYSQL_SSL=true`) và mã hóa ổ đĩa **Storage Encryption (AWS KMS)**.

### Bước 7.1: Kiến Trúc Kết Nối Ứng Dụng $\leftrightarrow$ Amazon RDS for MySQL

```mermaid
flowchart LR
    AppECS["ECS Fargate / EC2 / App Runner (VPC Connector)"] -->|"TCP 3306 (TLS/SSL)"| SG_RDS["Security Group: sg-pokermon-rds"]
    SG_RDS --> RDS_Primary["Amazon RDS MySQL 8.0 Primary (Private Subnet AZ-a)"]
    RDS_Primary -.->|"Synchronous Replication (Multi-AZ)"| RDS_Standby["Amazon RDS Standby (Private Subnet AZ-b)"]
    AppECS -.->|"Fetch DB Credentials"| Secrets["AWS Secrets Manager"]
```

### Bước 7.2: Tạo DB Subnet Group & Security Group (AWS CLI)

```bash
export AWS_REGION="ap-southeast-1"
export VPC_ID="vpc-xxxxxxxx"
export SUBNET_PRIV_A="subnet-aaaaaaaa"
export SUBNET_PRIV_B="subnet-bbbbbbbb"
export APP_SG_ID="sg-appxxxxxxxx"   # Security Group của ECS Task / EC2 / App Runner VPC Connector

# 1. Tạo DB Subnet Group trong 2 Private Subnets
aws rds create-db-subnet-group \
    --db-subnet-group-name pokermon-db-subnets \
    --db-subnet-group-description "Private subnets for POkermon RDS MySQL" \
    --subnet-ids $SUBNET_PRIV_A $SUBNET_PRIV_B \
    --region $AWS_REGION

# 2. Tạo Security Group cho RDS
export RDS_SG_ID=$(aws ec2 create-security-group \
    --group-name sg-pokermon-rds \
    --description "Allow MySQL 3306 only from POkermon App SG" \
    --vpc-id $VPC_ID \
    --query 'GroupId' --output text \
    --region $AWS_REGION)

# 3. Chỉ cho phép cổng 3306 từ Security Group của App
aws ec2 authorize-security-group-ingress \
    --group-id $RDS_SG_ID \
    --protocol tcp \
    --port 3306 \
    --source-group $APP_SG_ID \
    --region $AWS_REGION
```

### Bước 7.3: Khởi Tạo Amazon RDS for MySQL 8.0

```bash
# Khởi tạo RDS MySQL 8.0 (db.t4g.micro tiết kiệm cho MVP/Staging; đổi thành db.t4g.medium + --multi-az cho Production)
aws rds create-db-instance \
    --db-instance-identifier pokermon-mysql-prod \
    --db-instance-class db.t4g.micro \
    --engine mysql \
    --engine-version 8.0 \
    --master-username pokermon_admin \
    --master-user-password "<MAT_KHAU_MANH_TOI_THIEU_16_KY_TU>" \
    --db-name pokermon \
    --allocated-storage 20 \
    --max-allocated-storage 100 \
    --storage-type gp3 \
    --storage-encrypted \
    --db-subnet-group-name pokermon-db-subnets \
    --vpc-security-group-ids $RDS_SG_ID \
    --no-publicly-accessible \
    --backup-retention-period 7 \
    --deletion-protection \
    --region $AWS_REGION

# Chờ RDS sẵn sàng và lấy Endpoint
aws rds wait db-instance-available --db-instance-identifier pokermon-mysql-prod --region $AWS_REGION
export RDS_ENDPOINT=$(aws rds describe-db-instances \
    --db-instance-identifier pokermon-mysql-prod \
    --query 'DBInstances[0].Endpoint.Address' --output text \
    --region $AWS_REGION)
echo "RDS Endpoint: $RDS_ENDPOINT"
```

### Bước 7.4: Lưu Mật Khẩu DB An Toàn Với AWS Secrets Manager

Không hardcode mật khẩu DB trong mã nguồn hay GitHub Actions. Hãy lưu vào **AWS Secrets Manager**:

```bash
aws secretsmanager create-secret \
    --name pokermon/prod/mysql \
    --description "MySQL credentials for POkermon App" \
    --secret-string "{\"MYSQL_HOST\":\"$RDS_ENDPOINT\",\"MYSQL_PORT\":\"3306\",\"MYSQL_DATABASE\":\"pokermon\",\"MYSQL_USER\":\"pokermon_admin\",\"MYSQL_PASSWORD\":\"<MAT_KHAU_MANH>\"}" \
    --region $AWS_REGION
```

### Bước 7.5: Khởi Tạo Schema & Cấu Hình Biến Môi Trường Cho Ứng Dụng

Khi container **POkermon** khởi động với các biến môi trường bên dưới, [db-mysql.js](file:///c:/Users/Avenger/IdeaProjects/POkermon/db-mysql.js) sẽ **tự động tạo đầy đủ 4 bảng** (`CREATE TABLE IF NOT EXISTS ...`). Bạn cũng có thể chạy thủ công [sql/schema.sql](file:///c:/Users/Avenger/IdeaProjects/POkermon/sql/schema.sql) từ Bastion Host / EC2 trong cùng VPC:

```bash
mysql -h $RDS_ENDPOINT -P 3306 -u pokermon_admin -p pokermon < sql/schema.sql
```

**Bảng biến môi trường kết nối MySQL (áp dụng cho ECS Fargate, EC2 và App Runner):**

| Biến môi trường | Giá trị mẫu | Mô tả |
| :--- | :--- | :--- |
| `DB_DRIVER` | `mysql` | Kích hoạt adapter MySQL thay cho SQLite cục bộ |
| `MYSQL_HOST` | `pokermon-mysql-prod.xxxx.ap-southeast-1.rds.amazonaws.com` | Endpoint của Amazon RDS |
| `MYSQL_PORT` | `3306` | Cổng MySQL |
| `MYSQL_DATABASE` | `pokermon` | Tên database (charset `utf8mb4`) |
| `MYSQL_USER` | `pokermon_admin` | Tài khoản DB |
| `MYSQL_PASSWORD` | *(lấy từ AWS Secrets Manager)* | Mật khẩu DB |
| `MYSQL_SSL` | `true` | Bật mã hóa kết nối TLS/SSL tới AWS RDS |
| `MYSQL_POOL_SIZE` | `10` | Số lượng connection pool tối đa mỗi container |

#### Kết nối theo từng phương án triển khai:
* **Phương án 1 (ECS Fargate):** Khai báo biến `MYSQL_*` trong `environment` và trỏ `MYSQL_PASSWORD` qua trường `secrets` (ARN của Secrets Manager) trong `.aws/task-definition.json`. Đảm bảo `ecsTaskExecutionRole` có quyền `secretsmanager:GetSecretValue`.
* **Phương án 2 (Single EC2 với Docker Compose):** File [docker-compose.yml](file:///c:/Users/Avenger/IdeaProjects/POkermon/docker-compose.yml) đã tích hợp sẵn container `mysql:8.0` kèm volume `mysql_data` để chạy trọn gói trên 1 máy chủ; nếu muốn trỏ EC2 sang Amazon RDS, chỉ cần sửa `MYSQL_HOST` thành `$RDS_ENDPOINT` và bật `MYSQL_SSL=true`.
* **Phương án 3 (AWS App Runner):** Vì RDS nằm trong Private Subnet, vào tab **Networking** của App Runner $\to$ chọn **Custom VPC** $\to$ tạo **VPC Connector** gắn vào cùng VPC, Private Subnets và `APP_SG_ID` đã được mở cổng 3306 ở Bước 7.2.

### Bước 7.6: Kiểm Tra & Vận Hành Amazon RDS
* **Kiểm tra ứng dụng đã kết nối MySQL thành công:**
  ```bash
  curl https://<DOMAIN_CUA_BAN>/health
  # Kết quả mong đợi: {"status":"ok","dbDriver":"mysql","uptime":...}
  ```
* **Sao lưu & Khôi phục (Backup & PITR):** Automated Backups (7–35 ngày) cho phép khôi phục dữ liệu về bất kỳ giây nào (Point-in-Time Recovery) khi có sự cố xóa nhầm dữ liệu.
* **Giám sát CloudWatch cho RDS:** Thiết lập cảnh báo cho `CPUUtilization > 80%`, `FreeStorageSpace < 20%`, `DatabaseConnections` tiệm cận `max_connections` (nếu scale nhiều ECS Task, cân nhắc bật **Amazon RDS Proxy** để gom connection pool).

---

## 8. Sổ Tay Vận Hành & Giám Sát (Operations Runbook)

### 8.1 Các Chỉ Số Giám Sát Then Chốt (Key Monitoring Metrics)

DevOps cần thiết lập Dashboard và Alarms trên Amazon CloudWatch với các chỉ số sau:

| Tên chỉ số | Nguồn | Ngưỡng cảnh báo (Threshold) | Ý nghĩa & Hành động |
| :--- | :--- | :--- | :--- |
| **TargetResponseTime** | ALB | `> 200ms` liên tục trong 3 phút | Game có dấu hiệu phản hồi chậm. Cần kiểm tra CPU/RAM container. |
| **HTTPCode_Target_5XX_Count** | ALB | `> 5 lỗi` trong 1 phút | Ứng dụng gặp crash hoặc unhandled exceptions. Kiểm tra CloudWatch Logs ngay. |
| **CPUUtilization** | ECS / EC2 | `> 80%` trong 5 phút | Cần scale out thêm task hoặc nâng cấu hình CPU. |
| **MemoryUtilization** | ECS / EC2 | `> 85%` trong 5 phút | Nguy cơ OOM (Out Of Memory). Xem xét memory leak trong phòng chơi. |
| **ActiveConnectionCount** | ALB | Đột biến bất thường | Kiểm tra tấn công DDoS hoặc bot spam phòng chơi. |

### 8.2 Truy Vết & Quản Lý Logs (Log Aggregation)

* **Truy vấn lỗi trên CloudWatch Logs Insights:**
  ```sql
  fields @timestamp, @message
  | filter @message like /(?i)(error|exception|fail|crash)/
  | sort @timestamp desc
  | limit 50
  ```
* **Xem logs trực tiếp theo thời gian thực (Live Tail) trên PowerShell:**
  ```powershell
  aws logs tail /ecs/pokermon-app --follow --format short --region $AWS_REGION
  ```

---

## 9. Khắc Phục Sự Cố Thường Gặp (Troubleshooting Guide)

### Sự cố 1: Người chơi không nhận được bài / Lượt đánh bị trễ (SSE Buffering)
* **Triệu chứng:** Người chơi phải tải lại trang (F5) mới thấy lượt cược hoặc bài đổi.
* **Nguyên nhân:** Proxy hoặc Load Balancer đang đệm (buffer) dữ liệu SSE thay vì gửi ngay lập tức.
* **Cách khắc phục:**
  1. Nếu dùng **Nginx**: Đảm bảo block `location /api/rooms/.../stream` có cấu hình:
     ```nginx
     proxy_buffering off;
     proxy_cache off;
     chunked_transfer_encoding off;
     ```
  2. Nếu dùng **CloudFront**: Tắt cache cho path pattern `/api/rooms/*/stream` (Cache Policy: `CachingDisabled`, Origin Request Policy: `AllViewer`).

### Sự cố 2: Kết nối SSE bị ngắt sau 60 giây
* **Triệu chứng:** Trên console trình duyệt báo `EventSource reconnecting...` sau mỗi 60 giây.
* **Nguyên nhân:** ALB Idle Timeout hết hạn trước khi có dữ liệu mới.
* **Cách khắc phục:**
  1. Kiểm tra heartbeat trong `server.js` (hiện tại đã gửi `:ping\n\n` định kỳ 15 giây).
  2. Tăng **Idle timeout** trên ALB lên `300` giây.

### Sự cố 3: Hai người chơi cùng vào một phòng nhưng không thấy nhau
* **Triệu chứng:** Người chơi A và B cùng click vào "Bàn Vegas", nhưng A thấy bàn toàn bot và B cũng thấy bàn toàn bot.
* **Nguyên nhân:** Khi triển khai nhiều ECS Task (Multi-container), ALB điều hướng Người chơi A vào Task 1 và Người chơi B vào Task 2. Do trạng thái phòng đang lưu ở In-Memory của từng Task, hai người chơi bị tách ở 2 thế giới riêng biệt.
* **Cách khắc phục:**
  * **Giải pháp trước mắt:** Bật **Sticky Sessions** trên Target Group của ALB để đảm bảo client kết nối theo cookie.
  * **Giải pháp dài hạn (Scale-out):** Tích hợp **Amazon ElastiCache for Redis (Pub/Sub)** để các Task đồng bộ trạng thái phòng chơi với nhau.

### Sự cố 4: Triển khai phiên bản mới không làm gián đoạn ván bài (Rolling Deployment)
* **Quy trình:**
  1. ECS Fargate hỗ trợ **Rolling Update** với cấu hình:
     * Minimum Healthy Percent: `100%`
     * Maximum Percent: `200%`
  2. Khi deploy phiên bản mới, ECS sẽ khởi động Task mới trước. Khi `/health` trả về HTTP 200, ALB sẽ dần chuyển người chơi mới sang Task mới, trong khi Task cũ xử lý nốt tín hiệu `SIGTERM` và đóng dần kết nối trong 10-30 giây (Graceful Shutdown).

---

## 10. Checklist Sẵn Sàng Go-Live (DevOps Checklist)

- [ ] Khởi tạo Amazon RDS for MySQL 8.0 trong Private Subnet (tắt Public Access, bật Storage Encryption & Automated Backups).
- [ ] Lưu thông tin đăng nhập MySQL vào AWS Secrets Manager và bật `MYSQL_SSL=true`.
- [ ] Kiểm tra `/health` trả về `"status":"ok"` và `"dbDriver":"mysql"`.

- [ ] Cấu hình Domain trỏ về ALB qua Route 53 Alias Record (`A` record).
- [ ] Kích hoạt SSL/TLS qua AWS Certificate Manager (ACM) và tự động chuyển hướng HTTP $\to$ HTTPS.
- [ ] Bật Target Group Health Check tại `/health` (Status 200).
- [ ] Bật Target Group Stickiness (`lb_cookie`).
- [ ] Tăng ALB Idle Timeout lên tối thiểu `300s`.
- [ ] Cấu hình CloudWatch Alarm cho 5XX Error và High CPU/Memory.
- [ ] Thiết lập GitHub Actions Secrets (`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`).
- [ ] Kiểm tra kết nối từ thiết bị mạng ngoài và thử nghiệm 2 người chơi cùng lúc trên production domain.
