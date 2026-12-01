# Thiết kế cơ sở dữ liệu — Game Tiến Lên Miền Nam

**Môn học:** NT106
**Nhóm:** 9

## 1. Công nghệ sử dụng

- **Hệ quản trị cơ sở dữ liệu:** PostgreSQL.
- **Xác thực người dùng:** Supabase Authentication.
- **Lưu trữ dữ liệu:** PostgreSQL thông qua Supabase.

Supabase Authentication quản lý tài khoản và xác thực người dùng. Các dữ liệu như hồ sơ người chơi, phòng chơi, lịch sử ván, bảng xếp hạng và tin nhắn được lưu trong PostgreSQL.

## 2. Danh sách bảng dữ liệu

Dự kiến hệ thống sử dụng các bảng sau:

| Bảng                    | Chức năng |
| ----------------------- | --------- |
| `profiles`              | Lưu thông tin hồ sơ người chơi. |
| `rooms`                 | Lưu thông tin phòng đang hoạt động. |
| `room_players`          | Lưu danh sách người chơi trong từng phòng. |
| `game_sessions`         | Lưu snapshot phòng và trạng thái phiên để giữ lịch sử sau khi phòng bị xóa. |
| `game_session_players`  | Lưu người tham gia, thứ hạng và trạng thái riêng của từng người trong phiên. |
| `rankings`              | Lưu hoặc tổng hợp điểm xếp hạng người chơi. |
| `chat_logs`             | Lưu lịch sử tin nhắn trong phòng. |

## 3. Chi tiết các bảng

### 3.1. Bảng `profiles`

Lưu thông tin hồ sơ của người chơi đã được xác thực.

| Trường       | Kiểu dữ liệu dự kiến | Mô tả                                                     |
| ------------ | -------------------- | --------------------------------------------------------- |
| `id`         | UUID                 | Khóa chính, tham chiếu ID người dùng trong Supabase Auth. |
| `username`   | VARCHAR(50)          | Tên hiển thị của người chơi.                              |
| `avatar_url` | TEXT                 | Đường dẫn ảnh đại diện, có thể để trống.                  |
| `created_at` | TIMESTAMPTZ          | Thời điểm tạo hồ sơ.                                      |

### 3.2. Bảng `rooms`

Lưu thông tin các phòng chơi.

| Trường        | Kiểu dữ liệu dự kiến | Mô tả                                           |
| ------------- | -------------------- | ----------------------------------------------- |
| `id`          | UUID                 | Khóa chính của phòng.                           |
| `room_code`   | VARCHAR(10)          | Mã phòng để tham gia; mã mới gồm 6 chữ số, các mã cũ vẫn được chấp nhận khi nhập bằng bàn phím. |
| `name`        | VARCHAR(32)          | Tên hiển thị của phòng; có thể trống với phòng cũ. |
| `host_id`     | UUID                 | ID người tạo phòng, tham chiếu `profiles.id`.   |
| `mode`        | VARCHAR(20)          | Chế độ chơi đã chọn.                            |
| `max_players` | SMALLINT             | Số người chơi tối đa: 2 hoặc 4.                 |
| `status`      | VARCHAR(20)          | Trạng thái phòng: chờ, đang chơi hoặc kết thúc. |
| `created_at`  | TIMESTAMPTZ          | Thời điểm tạo phòng.                            |


### 3.3. Bảng `room_players`

Lưu thông tin người chơi tham gia từng phòng.

| Trường      | Kiểu dữ liệu dự kiến | Mô tả                                |
| ----------- | -------------------- | ------------------------------------ |
| `room_id`   | UUID                 | Khóa ngoại tham chiếu `rooms.id`.    |
| `player_id` | UUID                 | Khóa ngoại tham chiếu `profiles.id`. |
| `joined_at` | TIMESTAMPTZ          | Thời điểm tham gia phòng.            |
| `is_ready`  | BOOLEAN              | Trạng thái sẵn sàng của người chơi.  |

Khóa chính dự kiến là cặp (`room_id`, `player_id`) để tránh một người chơi có nhiều bản ghi trong cùng phòng.

Không cần tạo thêm bảng để hỗ trợ tạo/tham gia/bắt đầu phòng hoặc mời thành viên ra. Hành động mời ra xóa membership của người chơi khỏi `room_players`; nếu Supabase bật RLS, cần policy cho phép chủ phòng xóa membership khi phòng đang ở trạng thái `waiting`.

### 3.4. Bảng `game_sessions`

Lưu snapshot độc lập với `rooms`, vì vậy lịch sử vẫn tồn tại sau khi phòng bị xóa.

| Trường        | Kiểu dữ liệu | Ràng buộc và mô tả |
| ------------- | ------------ | ------------------ |
| `id`          | UUID         | Khóa chính; dùng ID phòng làm ID phiên để thao tác ghi có thể lặp an toàn. |
| `room_id`     | UUID         | ID phòng gốc; không đặt khóa ngoại đến `rooms` để lịch sử còn khi phòng bị xóa. |
| `room_code`   | VARCHAR(10)  | Mã phòng tại thời điểm tạo. |
| `room_name`   | VARCHAR(32)  | Snapshot tên phòng, có thể trống. |
| `owner_id`    | UUID         | ID chủ phòng, dùng trong chính sách RLS. |
| `mode`        | VARCHAR(20)  | Chế độ chơi tại thời điểm tạo phòng. |
| `max_players` | SMALLINT     | Chỉ nhận `2` hoặc `4`. |
| `match_id`    | UUID         | ID ván do game server tạo; duy nhất và có thể trống trước khi bắt đầu. |
| `status`      | VARCHAR(20)  | Chỉ nhận `WAITING`, `PLAYING`, `COMPLETED` hoặc `CANCELLED`. |
| `created_at`  | TIMESTAMPTZ  | Thời điểm tạo phòng. |
| `started_at`  | TIMESTAMPTZ  | Thời điểm bắt đầu ván, có thể trống. |
| `ended_at`    | TIMESTAMPTZ  | Thời điểm kết thúc hoặc hủy, có thể trống. |

Bảng có index theo `created_at` giảm dần để phục vụ sắp xếp lịch sử mới nhất.

### 3.5. Bảng `game_session_players`

Lưu snapshot tên và kết quả cá nhân để người chơi vẫn xem được lịch sử sau khi rời phòng.

| Trường       | Kiểu dữ liệu | Ràng buộc và mô tả |
| ------------ | ------------ | ------------------ |
| `session_id` | UUID         | Khóa ngoại đến `game_sessions.id`, xóa phiên thì xóa các dòng người chơi liên quan. |
| `player_id`  | UUID         | Khóa ngoại đến `profiles.id`; xóa hồ sơ sẽ xóa lịch sử cá nhân liên quan. |
| `username`   | VARCHAR(50)  | Snapshot tên hiển thị tại thời điểm tham gia. |
| `status`     | VARCHAR(20)  | Chỉ nhận `WAITING`, `PLAYING`, `LEFT`, `CANCELLED`, `FINISHED` hoặc `FORFEIT`. |
| `placement`  | SMALLINT     | Thứ hạng cuối ván, có thể trống nếu ván chưa có kết quả. |
| `joined_at`  | TIMESTAMPTZ  | Thời điểm tham gia; dùng cùng `player_id` để sắp xếp lịch sử người chơi. |
| `left_at`    | TIMESTAMPTZ  | Thời điểm rời phòng hoặc kết thúc ván, có thể trống. |

Khóa chính là cặp (`session_id`, `player_id`). Chủ phòng hủy phòng chờ sẽ ghi `CANCELLED`; thành viên tự rời phòng chờ sẽ ghi `LEFT`; người rời ván đang diễn ra được tính kết quả `FORFEIT` sau thời gian chờ kết nối lại.

Bảng có index theo (`player_id`, `joined_at` giảm dần) để lấy lịch sử của một người chơi. RLS cho phép người chơi đọc lịch sử của mình; chủ phòng có thể ghi trạng thái phiên và kết quả của những người chơi trong phòng.

Áp dụng cấu trúc và RLS bằng cách chạy migration tạo hai bảng lịch sử trong Supabase SQL Editor trước khi dùng tính năng.

### 3.6. Bảng `rankings`

Lưu điểm xếp hạng tổng hợp của người chơi.

| Trường           | Kiểu dữ liệu dự kiến | Mô tả                                 |
| ---------------- | -------------------- | ------------------------------------- |
| `player_id`      | UUID                 | Khóa chính, tham chiếu `profiles.id`. |
| `total_points`   | INTEGER              | Tổng điểm xếp hạng.                   |
| `matches_played` | INTEGER              | Tổng số ván đã tham gia.              |
| `matches_won`    | INTEGER              | Tổng số ván thắng.                    |
| `updated_at`     | TIMESTAMPTZ          | Thời điểm cập nhật gần nhất.          |

Nếu bổ sung xếp hạng, điểm cần được tính nhất quán từ `game_session_players`.

### 3.7. Bảng `chat_logs`

Lưu lịch sử tin nhắn trong phòng.

| Trường       | Kiểu dữ liệu dự kiến | Mô tả                                   |
| ------------ | -------------------- | --------------------------------------- |
| `id`         | UUID                 | Khóa chính của tin nhắn.                |
| `room_id`    | UUID                 | Khóa ngoại tham chiếu `rooms.id`.       |
| `sender_id`  | UUID                 | ID người gửi, tham chiếu `profiles.id`. |
| `message`    | VARCHAR(500)         | Nội dung tin nhắn (tối đa 500 ký tự).   |
| `created_at` | TIMESTAMPTZ          | Thời điểm gửi tin nhắn.                 |

Chỉ thành viên của phòng được đọc lịch sử hoặc gửi tin nhắn. Lịch sử chat được tải giới hạn 50 tin gần nhất; xóa phòng sẽ xóa tin nhắn liên quan theo khóa ngoại cascade.

## 4. Quan hệ giữa các bảng

- Một hồ sơ người chơi có thể tham gia nhiều phòng thông qua `room_players`.
- Một phòng có nhiều người chơi thông qua `room_players`; snapshot lịch sử tương ứng được lưu trong `game_sessions`.
- Mỗi phiên lịch sử có kết quả của nhiều người chơi trong `game_session_players`.
- Mỗi người chơi có thể có nhiều kết quả ván đấu.
- Mỗi người chơi có một bản ghi tổng hợp trong `rankings`.
- Một phòng có thể có nhiều tin nhắn trong `chat_logs`.

## 5. Sơ đồ quan hệ dữ liệu

```mermaid
erDiagram
    PROFILES ||--o{ ROOM_PLAYERS : joins
    ROOMS ||--o{ ROOM_PLAYERS : contains
    GAME_SESSIONS ||--o{ GAME_SESSION_PLAYERS : records
    PROFILES ||--o{ GAME_SESSION_PLAYERS : participates
    PROFILES ||--o| RANKINGS : has
    ROOMS ||--o{ CHAT_LOGS : contains
    PROFILES ||--o{ CHAT_LOGS : sends

    PROFILES {
        uuid id PK
        varchar username
        text avatar_url
        timestamptz created_at
    }

    ROOMS {
        uuid id PK
        varchar room_code
        uuid host_id FK
        varchar mode
        smallint max_players
        varchar status
        timestamptz created_at
    }

    ROOM_PLAYERS {
        uuid room_id PK, FK
        uuid player_id PK, FK
        timestamptz joined_at
        boolean is_ready
    }

    GAME_SESSIONS {
        uuid id PK
        uuid room_id
        varchar room_code
        varchar room_name
        uuid owner_id
        varchar mode
        smallint max_players
        uuid match_id
        varchar status
        timestamptz created_at
        timestamptz started_at
        timestamptz ended_at
    }

    GAME_SESSION_PLAYERS {
        uuid session_id PK, FK
        uuid player_id PK, FK
        varchar username
        varchar status
        smallint placement
        timestamptz joined_at
        timestamptz left_at
    }

    RANKINGS {
        uuid player_id PK, FK
        integer total_points
        integer matches_played
        integer matches_won
        timestamptz updated_at
    }

    CHAT_LOGS {
        uuid id PK
        uuid room_id FK
        uuid sender_id FK
        varchar message
        timestamptz created_at
    }
```

## 6. Nguyên tắc thiết kế

- Dùng UUID để định danh các bản ghi chính.
- Thiết lập khóa chính, khóa ngoại và ràng buộc dữ liệu phù hợp.
- Không lưu mật khẩu dạng văn bản thuần trong bảng `profiles`; việc xác thực do Supabase Authentication đảm nhiệm.
- Chỉ lưu dữ liệu cần thiết cho hồ sơ, phòng chơi, lịch sử ván, kết quả, xếp hạng và trò chuyện.
- Phân quyền truy cập bằng Row Level Security (RLS) của Supabase.
- Trạng thái ván đấu và nước đánh hợp lệ phải được xử lý, xác thực bởi server game; không tin dữ liệu do client tự gửi lên.
- Không lưu bài trên tay của người chơi vào dữ liệu công khai hoặc gửi bài riêng của người chơi khác cho client.
