# Recruit Studio — Vite frontend + FastAPI backend

Ứng dụng local quản lý bài tuyển dụng, nhiều nhóm Facebook, duyệt bài, lịch đăng tháng và thống kê kết quả gửi.

## Cấu trúc

- frontend/: giao diện Vite, chạy bằng npm run dev, cổng 5173.
- backend/: FastAPI, môi trường Python backend/.venv, cổng 8000.
- FastAPI điều khiển Playwright MCP qua backend/browser_worker.mjs, mcp-bridge.mjs và facebook.mjs. Mỗi MCP khởi chạy khi bạn mở Facebook hoặc giao việc cho nó.
- data/recruit.sqlite3: SQLite lưu bài, lịch và kết quả từng nhóm.
- Mỗi MCP có hồ sơ Edge riêng trong data/browser/, data/browser-2/ hoặc data/browser-3/. Không chia sẻ thư mục data.
- legacy/v2/: mã Node bản cũ, không dùng khi chạy bản mới.

## Chạy trên máy hiện tại

Các thư viện đã được cài sẵn. Mở hai cửa sổ PowerShell và giữ cả hai chạy.

Cửa sổ 1 — backend (dùng trực tiếp Python của venv, không cần đổi ExecutionPolicy):

```powershell
cd D:\mcp
.\backend\.venv\Scripts\python.exe -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

Nếu muốn kích hoạt venv trước, có thể dùng:

```powershell
cd D:\mcp
.\backend\.venv\Scripts\Activate.ps1
python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

Cửa sổ 2 — frontend:

```powershell
cd D:\mcp\frontend
npm.cmd run dev
```

Mở http://127.0.0.1:5173. API docs: http://127.0.0.1:8000/docs.

Có thể chạy npm.cmd run dev hoặc npm.cmd start ngay tại D:\mcp; cả hai đều chạy frontend mới trên cổng 5173.

Dừng bằng Ctrl+C trong từng cửa sổ. Nếu cổng cũ 3000 vẫn có chương trình chạy:

```powershell
netstat -ano | findstr :3000
```

Xác định PID ở dòng LISTENING, kiểm tra đúng chương trình bằng tasklist /FI "PID eq 1234", rồi thay 1234 bằng PID thực tế:

```powershell
taskkill /PID 1234 /F
```

Không dùng taskkill theo toàn bộ tên node.exe vì có thể dừng ứng dụng khác.

## Cài lại khi cần

Cần Python 3.11+, Node.js 22+ và Microsoft Edge.

```powershell
cd D:\mcp
python -m venv backend\.venv
.\backend\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
npm.cmd install
npm.cmd install --prefix frontend
```

npm ở thư mục gốc cài Playwright MCP dùng cho backend; npm ở frontend cài Vite. Backend HTTP và toàn bộ nghiệp vụ chạy bằng FastAPI, không chạy HTTP server Node cũ.

## Tính năng

1. Bài viết: trạng thái Tất cả, Ý tưởng, Bản nháp, Chờ duyệt, Đã duyệt, Đã lên lịch, Đã đăng. Tìm theo vị trí hoặc nội dung.
2. Tạo bài mới: nhập nguyên văn nội dung, chọn nhóm và cấu hình đăng. Có thể giữ chế độ mặc định theo số nhóm, đăng toàn bộ danh sách lần lượt hoặc chia đợt. Tự đặt khoảng nghỉ, số nhóm mỗi đợt và hạn mức ngày. Link nhóm trùng được gộp.
3. Duyệt: gửi chờ duyệt, kiểm tra nội dung/danh sách/nội quy, đánh dấu xác nhận rồi duyệt. Sửa nội dung hoặc nhóm sẽ hủy duyệt và lịch cũ.
4. Lịch đăng: lịch tháng, tháng trước/sau, về hôm nay; bấm sự kiện xem bài. Ngày giờ hiển thị theo Việt Nam GMT+7. Lịch lưu bằng UTC trong SQLite.
5. Lên lịch: sau khi duyệt, chọn ngày giờ tương lai và xác nhận cho phép tự đăng bản đã duyệt. Có thể đổi hoặc hủy lịch.
6. Thống kê: tổng bài, số lượt gửi thành công, số bài lên lịch, số nhóm lỗi/chưa rõ kết quả, lượt gửi 7 ngày và phân bố trạng thái. Không giả lập lượt xem, thích hay bình luận.
7. Nhân bản: tạo bản nháp mới để chỉnh sửa bài đã gửi. Bản nhân chưa có quyền đăng, vẫn phải duyệt và kiểm tra trùng nội dung.

## Điều kiện lịch đăng và Facebook

- Máy chủ FastAPI và máy tính phải đang hoạt động. Bạn cần đăng nhập Facebook trong cửa sổ Edge riêng trước khi đến lịch; không nhập mật khẩu Facebook vào ứng dụng.
- Đóng frontend không dừng lịch hoặc hàng chờ ở backend. Máy ngủ hoặc tắt thì không thể gửi bài.
- Một backend duy nhất cho mỗi thư mục dữ liệu. Không chạy nhiều workers; khóa dữ liệu ngăn hai backend hoạt động đồng thời. Trong lúc hàng chờ chạy, không điều khiển cửa sổ Edge đó bằng tay.
- Hàng chờ gửi lần lượt, nghỉ giữa các nhóm. Khi một bài đang chạy, bài theo lịch khác đợi đến lượt. Giờ lịch là thời điểm bắt đầu sớm nhất, không bảo đảm gửi chính xác từng giây.
- Khi khởi động lại, lịch tương lai còn nguyên quyền đã xác nhận. Lịch đã quá hạn trong lúc tắt sẽ tạm ngưng để bạn cho phép chạy lại. Bài gửi dở không tự tiếp tục.
- Tạm dừng không thu hồi một lần gửi đã bắt đầu. Lần gửi chưa rõ kết quả cần kiểm tra cả bài đang chờ duyệt trong nhóm rồi xác nhận trên giao diện.
- Đã đăng trong danh sách nghĩa là ứng dụng gửi xong toàn bộ nhóm. Bài có thể còn chờ quản trị viên Facebook duyệt.
- Chỉ chọn nhóm cho phép tuyển dụng và tuân thủ nội quy. Khoảng nghỉ không bảo đảm tránh đánh dấu spam; không có chức năng né phát hiện hay vượt hạn chế.
- Nội dung trùng trong cùng nhóm bị chặn 24 giờ. Khi lỗi hoặc nhận thấy thông báo hạn chế, hàng chờ dừng; không tự thử lại một lần gửi có kết quả chưa rõ.
- Giao diện Facebook thay đổi theo tài khoản và ngôn ngữ, nên cần thử với tài khoản thật. Phiên phát triển kiểm tra bằng trình duyệt giả lập và local UI; chưa đăng bài thật lên Facebook.

## Dữ liệu cũ

Lần chạy đầu nhập data/drafts.json vào SQLite, không xóa file cũ. Bài chưa gửi cần được duyệt lại sau chuyển đổi; lịch sử từng nhóm được giữ. Bản mẫu ảnh cũ không dùng để đăng.

## Kiểm tra và build

```powershell
cd D:\mcp
npm.cmd test
npm.cmd run test:ui
npm.cmd run build
```

Kiểm tra UI cần hai cổng 5173 và 8140 trống, chạy dữ liệu tạm, không mở hay gửi bài lên Facebook. Test bao gồm trạng thái, nhiều link, duyệt, lịch, chặn trùng, khoảng nghỉ, phục hồi gián đoạn, tìm kiếm, lịch tháng và màn hình nhỏ. Build frontend nằm trong frontend/dist.

Tài liệu tham khảo: https://fastapi.tiangolo.com/ ; https://vite.dev/config/server-options ; https://github.com/microsoft/playwright-mcp

## Nhóm Facebook đã lưu

Vào mục Nhóm đã lưu để lưu link và tên nhóm, hoặc nhập nhiều link cùng lúc. Có thể đổi tên, tìm nhóm và bỏ lưu. Link được chuẩn hóa, gộp trùng; những nhóm có trong bài cũ tự được thêm vào danh sách dùng lại. Dữ liệu lưu ở bảng saved_groups trong SQLite.

Tên có thể nhập thủ công. Nếu chưa có tên thật, hệ thống hiển thị tên nhận diện từ link và ghi rõ chưa có tên Facebook. Sau khi tự đăng nhập Facebook, có thể bấm Lấy tên từ Facebook cho từng nhóm; thao tác này chỉ đọc tên, không đăng bài và bị chặn khi hàng chờ đang chạy. Việc đọc tên thật còn phụ thuộc giao diện/quyền xem nhóm; có thể nhập tên thủ công khi không đọc được.

Khi tạo hoặc chỉnh bài, tích chọn nhóm theo tên, tìm kiếm, chọn tất cả nhóm đang hiển thị hoặc bỏ chọn hết. Mặc định bài mới chưa chọn nhóm nào. Chỉ nhóm được tích và link bổ sung nhập tay mới được lưu vào bài. Có thể lưu thêm nhóm ngay trong màn hình soạn mà không mất nội dung hoặc các nhóm đang tích.

Đổi tên hoặc bỏ lưu một nhóm không thay đổi nhóm nhận bài của bài cũ đã duyệt. Muốn đổi nhóm nhận bài phải chỉnh bài và duyệt lại như trước.

Kiểm tra riêng tính năng này:

```powershell
npm.cmd run test:groups
```

Kiểm tra dùng cổng 5181/8141 và dữ liệu tạm, không gửi bài lên Facebook. Khi cập nhật tính năng, khởi động lại FastAPI rồi tải lại frontend bằng Ctrl+F5.

## Kiểm tra và tương thích Playwright MCP

Bridge đọc tools/list khi kết nối và tự chọn browser_run_code hoặc browser_run_code_unsafe theo phiên bản thực tế. Công cụ chạy code chỉ nhận chương trình cố định từ backend; web không nhận JavaScript tùy ý. Khi timeout, bridge đóng kết nối cũ, báo lỗi rõ và không tự gửi lại thao tác.

```powershell
cd D:\mcp
npm.cmd run test:mcp
npm.cmd run check:mcp
.\backend\.venv\Scripts\python.exe scripts\mcp-backend-smoke.py
```

Hai smoke check dùng Edge không giao diện, profile tách biệt và ô nhập thử trên about:blank; không truy cập Facebook, không dùng profile tài khoản đã lưu. Khi chạy trong sandbox hạn chế tiến trình trình duyệt, có thể gặp timeout; kiểm tra trực tiếp trong PowerShell của bạn hoặc cấp quyền cho lệnh kiểm tra cụ thể. Kiểm tra Python bao trùm đường kết nối backend -> worker Node -> MCP -> Edge.

Sau cập nhật bridge, dừng backend bằng Ctrl+C rồi chạy lại lệnh Uvicorn ở trên. Frontend không cần cài lại thư viện.


## Lịch đăng theo số nhóm

- Chế độ mặc định: 1–3 nhóm gửi lần lượt; từ 4 nhóm dùng khung 11:45, 17:30, 20:30 theo giờ Việt Nam, tối đa 4 lượt/khung trong phiên 30 phút. Nếu lỡ phiên thì chờ khung tiếp theo.
- Đăng toàn bộ danh sách lần lượt: bắt đầu ở giờ bạn cho phép/lên lịch, không phụ thuộc các khung cố định. Mỗi bài tối đa 100 nhóm, gửi lần lượt với khoảng nghỉ bạn đặt.
- Chia đợt: tự đặt số nhóm/đợt (1–100) và thời gian nghỉ giữa các đợt (1–10080 phút). Ví dụ 4 nhóm/đợt, cách 2 phút/nhóm và nghỉ 30 phút sau mỗi đợt. Khoảng nghỉ giữa hai đợt tối thiểu bằng khoảng cách giữa nhóm.
- Khoảng cách nhóm đặt từ 1–1440 phút, mặc định 3. Hạn mức ngày đặt từ 1–100, mặc định 12. Khi xét ngưỡng của bài đang chạy, số đã dùng tính tổng lượt gửi của tất cả bài trong ngày Việt Nam, kể cả lịch sử đã xóa/lần gửi chưa rõ; tạo bài mới không xóa số đã dùng. Đây là hạn mức ứng dụng, không phải hạn mức Facebook cho phép.
- Hết lượt trong khung hoặc trong ngày: phần còn lại tự chuyển sang khung/ngày tiếp theo sau khi bạn đã xác nhận cho phép chạy. Ví dụ danh sách 13 nhóm từ trước 11:45: tối đa 4 lượt ở mỗi khung hôm nay, nhóm thứ 13 ở khung tiếp theo của ngày mai.
- Khi lên lịch từ 4 nhóm, ngày/giờ bạn nhập là thời điểm bắt đầu sớm nhất; hệ thống lưu khung phù hợp tiếp theo. Bạn có thể hủy lịch trên chi tiết bài.
- Vẫn cần duyệt và cho phép chạy. Khi gặp lỗi hoặc thông báo hạn chế thì dừng, không tự thử lại. Máy chủ cần hoạt động khi đến lịch.
- Lịch này là chính sách vận hành ứng dụng, không bảo đảm tránh bị Facebook đánh dấu spam.

Kiểm tra bao gồm chuyển chế độ 3/4 nhóm, múi giờ, khoảng nghỉ sau khi gửi xong, giới hạn chung 12 lượt, tối đa 4 lượt mỗi khung và chuyển 13 nhóm sang ngày tiếp theo. Sau cập nhật, tự khởi động lại FastAPI và Ctrl+F5 frontend.

## Điều phối MCP

Chạy một backend FastAPI. Mở **Điều phối MCP** trên web để xem tiến độ và chọn từ 1 đến 3 MCP. Mặc định là 3. Ứng dụng lưu lựa chọn trên máy. Để đổi số lượng, tạm dừng hàng đăng và đợi các thao tác đang chạy hoàn tất.

| MCP | Công việc khi bật cả 3 |
| --- | --- |
| MCP 1 | Đăng lần lượt các bài bạn đã cho phép theo khoảng nghỉ và giới hạn hiện có. |
| MCP 2 | Kiểm tra trạng thái bài, rồi Thích và bình luận khi xác nhận đã đăng. |
| MCP 3 | Lấy và đối chiếu tên nhóm theo đường dẫn đã lưu. |

Nhấn **Mở Facebook** trên từng thẻ và đăng nhập cùng tài khoản ở các cửa sổ Edge nếu được yêu cầu. MCP 1 dùng lại hồ sơ cũ. Sau khi khởi động lại backend, mở MCP 2 để bật quét tự động. Việc kiểm tra tên hàng loạt chạy trong tab ứng dụng, bạn có thể chuyển mục nhưng cần giữ tab mở.

Khi chọn 2 MCP, MCP 2 kiêm kiểm tra tên nhóm. Khi chọn 1, MCP 1 xử lý lần lượt cả ba loại việc.

### Đặt chu kỳ quét

Trong **Điều phối MCP**, nhập số phút từ 1 đến 1440 cho từng tác vụ rồi nhấn **Lưu chu kỳ**. Cấu hình áp dụng ngay và được lưu trên máy.

- **Quét lịch đăng** mặc định mỗi phút. Khi hàng đăng rảnh, MCP 1 tìm bài đã hẹn. Nếu đến giờ hẹn sớm hơn lần quét tiếp theo hoặc bạn nhấn **Đăng ngay**, MCP 1 xử lý ngay khi đủ điều kiện. Khoảng nghỉ giữa các nhóm vẫn theo cấu hình của bài.
- **Kiểm tra lần đầu sau** mặc định 10 phút, tính riêng từ lúc gửi xong vào từng nhóm. Nếu cần, MCP kiểm tra lại tối đa 2 lần, mỗi lần cách lần kiểm tra trước 20 phút.
- MCP 1 và MCP 2 có thể làm việc cùng lúc ở hai nhóm khác nhau. MCP 3 chỉ kiểm tra khi bạn nhấn **Lấy tên từ Facebook**, **Kiểm tra tên** hoặc **Kiểm tra tên nhóm đã chọn** trong **Nhóm đã lưu**.

## MCP tự kiểm tra bài được duyệt trong nhóm

Ví dụ, bài gửi lúc 09:00 sẽ được kiểm tra từ 09:10, 09:30 và 09:50 nếu MCP đang mở và rảnh. Khi xác minh bài đã đăng, MCP xử lý Thích và bình luận ngay. Sau khi hoàn tất, ứng dụng không tự quét lại bài đó trong nhóm, kể cả khi khởi động lại.

Nếu lần quét tự động thứ ba xác minh bài đang chờ hoặc bị từ chối, ứng dụng giữ kết quả cuối cùng, ngừng theo dõi bài cũ và cho phép gửi bài mới vào nhóm. Bài cũ có thể vẫn được duyệt trên Facebook sau đó. Quy tắc chặn nội dung trùng trong 24 giờ vẫn áp dụng. Nếu không xác định được trạng thái ở lần cuối thì ứng dụng giữ khóa để người dùng kiểm tra.

Các bài cũ thiếu thời điểm gửi chính xác hoặc link có thể cần xác nhận thủ công. Không bảo đảm đọc được mọi giao diện Facebook. Kết quả kiểm tra và link bằng chứng lưu vào từng nhóm của bài. Sau lỗi gửi chưa rõ, chỉ khi tìm đúng bài bằng bằng chứng mới xác nhận là đã gửi. Kiểm tra không gửi lại bài.

Tính năng đã kiểm tra bằng dữ liệu giả lập và kiểm tra parser/DOM, chưa xác minh với một bài đang chờ duyệt thật trên tài khoản của người dùng. Tự khởi động lại backend để áp dụng; Ctrl+F5 frontend. Không có dịch vụ ứng dụng nào được khởi động trong lần triển khai này.

### Sửa nhận diện bài chờ duyệt

Kiểm tra MCP đọc bảng tin/link bài, sau đó nếu chưa xác định thì mở lần lượt /groups/<group>/my_pending_content/ và /groups/<group>/my_declined_content/. Đây là các đường dẫn đã quan sát trực tiếp trên phiên Facebook của người dùng. Bộ đọc mở rộng nội dung và đối chiếu toàn bộ bài, gồm emoji hiển thị bằng ảnh. Bài khớp duy nhất trong mục Đang chờ được ghi nhận pending; trong mục Bị từ chối được ghi nhận rejected. Không cần permalink công khai cho hai trạng thái này. Không suy ra đã duyệt từ trang Nội dung của bạn hoặc từ số đếm trên menu. Nhiều bài giống nội dung hoặc không đọc được toàn bộ text vẫn giữ trạng thái chưa xác định.

Dấu **\\*** cạnh tên nhóm trong Thống kê cho biết nhóm từng từ chối bài. Ứng dụng lưu lịch sử này trên máy, kể cả khi trạng thái bài thay đổi hoặc bạn xóa bài khỏi danh sách.

### Theo dõi đủ bốn mục Facebook

Mỗi lượt kiểm tra đọc cả my_pending_content, my_posted_content, my_declined_content và my_removed_content của đúng nhóm. Chỉ cập nhật khi tìm thấy duy nhất đầy đủ nội dung bài trong một trong bốn mục Đang chờ, Đã đăng thành công, Bị nhóm từ chối hoặc Đã gỡ. Nội dung trùng nhiều mục, bị rút gọn hoặc không tải được sẽ trả về chưa xác định, giữ kết quả đã xác minh trước đó và ghi chú lần kiểm tra. Bài bị từ chối hoặc đã gỡ không tự gửi lại. Bài bị từ chối áp dụng quy tắc ba lần kiểm tra ở trên. Với bài đã hoàn tất Thích và bình luận, bạn cần kiểm tra thủ công nếu muốn biết bài có bị gỡ sau đó hay không.

### Tự thích và bình luận sau xác minh

Sau kết quả quét Đã đăng, ứng dụng tự lấy và lưu permalink/mã bài trước khi thích và bình luận “Quan tâm đến vị trí thì ib mình nhé”. Chưa có link thì mở mục Đã đăng của đúng nhóm, tìm duy nhất đầy đủ nội dung, lấy link trong chính thẻ bài; khi cần thì bấm liên kết thời điểm đăng của đúng bài để mở permalink. Không lấy link của bài bên cạnh hoặc link bên trong nội dung. Link được lưu vào dữ liệu trước khi thao tác, rồi MCP mở đúng permalink để thích và bình luận. Không mở lại trang cá nhân hoặc quét lại bốn mục trong bước tương tác. Chưa lấy được link thì giữ trạng thái chờ và thử lại ở lượt quét tiếp theo. Không tương tác bài đang chờ, bị từ chối, đã gỡ hoặc bài đã xóa local.

Lượt tương tác được ghi vào dữ liệu trước khi thao tác và không tự thử lại nếu bị ngắt hoặc chưa rõ kết quả sau thao tác. Nếu bài đã thích thì không bấm bỏ thích; nếu thấy bình luận cùng nội dung thì không gửi thêm. Nếu chưa có ô nhập, bấm Bình luận trên đúng bài để mở. Chi tiết bài hiển thị ghi chú kết quả. Quét định kỳ vẫn theo dõi bốn trạng thái để phát hiện bài bị gỡ sau đó. Kiểm tra mô phỏng trong trình duyệt riêng đã chạy; chưa xác minh chức năng bằng thao tác trên Facebook thật. Khởi động lại backend và tải lại frontend để áp dụng.

### Nhập và phân loại thư viện nhóm từ Excel

Trong Nhóm đã lưu, chọn Nhập Excel, tải .xlsx, xem trước số nhóm/danh mục rồi Lưu danh sách nhóm. Đọc cột GROUP FACEBOOK hoặc Tên / Link, gồm hyperlink ẩn; chỉ nhận link nhóm trực tiếp, gộp URL trùng và bỏ qua link bài viết, ảnh hoặc link không hợp lệ. Không nhập sheet ứng viên hay diễn giải các ghi chú trong workbook thành lệnh đăng bài.

Danh mục lấy từ cột TYPES / Danh mục nếu có; bổ sung Quận 9, Cơ khí, Thủ Đức khi tên nhóm có từ khóa rõ ràng. Nhóm không khớp để Chưa phân loại, không suy đoán các nhóm chung là phù hợp ngành nghề. Một nhóm có nhiều nhãn. Sửa nhãn ở Tên & danh mục. Bộ lọc có tại thư viện và phần chọn nhóm khi tạo bài; Chọn tất cả đang hiển thị chỉ chọn các nhóm trong bộ lọc, bỏ qua nhóm đang bị khóa. Đổi bộ lọc giữ các ô đã tích; dùng Bỏ chọn hết nếu muốn thay toàn bộ danh sách. Mỗi bài tối đa 100 nhóm.

File tối đa 12 MB; không lưu workbook gốc lên server hoặc GitHub. Danh sách và danh mục nằm trong database local. Nếu có file JSON do người dùng yêu cầu chuẩn bị tại data/group-imports, backend nhập một lần khi khởi động; các lần khởi động tiếp theo giữ nguyên sửa đổi thủ công. Tên nhóm đã tự đặt được giữ khi nhập trùng. Nhập nhóm không tự tạo lịch hoặc đăng bài. Khởi động lại backend và Ctrl+F5 frontend để áp dụng bản cập nhật.

### Tự gom các link đã lưu vào danh mục

Vào Nhóm đã lưu, tích ô trước các nhóm cần gom (hoặc Chọn tất cả đang hiển thị), bấm Thêm vào danh mục, nhập tên như Quận 9 rồi Lưu vào danh mục. Có thể chọn danh mục đã có để thêm nhóm. Lựa chọn được giữ khi tìm kiếm, đổi bộ lọc và làm mới dữ liệu. Tên/link Facebook và các danh mục cũ được giữ nguyên; thao tác chỉ sắp xếp thư viện, không đăng bài. Khi tạo bài, lọc Quận 9 rồi chọn các nhóm bên trong. File Excel và dữ liệu local không đưa vào Git.

### Mở bài bằng Xem trong nhóm

Nếu thẻ bài Đã đăng có nút Xem trong nhóm, MCP ưu tiên bấm đúng nút trên thẻ khớp nội dung, mở hộp Bài viết của… rồi thích/bình luận trong chính hộp đó. Giữ nguyên hộp đang mở, không điều hướng mất hộp để quét lại. Trường hợp Facebook không đổi URL vẫn hoạt động bằng phiên ngữ cảnh dùng một lần trong worker, chỉ hợp lệ cho đúng nhóm/nội dung và không lưu token vào database. Nếu hộp đóng hoặc ngữ cảnh đổi thì dừng và chờ lần kiểm tra sau. Nếu đọc được permalink từ hộp thì lưu vào bài; không tạo URL giả nếu Facebook chưa hiển thị mã bài. Đã kiểm tra bằng DOM mô phỏng, chưa thử bình luận trên Facebook thật.

### Phân biệt bài vừa gửi với bài cũ giống nội dung

Trước khi bấm Xem trong nhóm, bộ chọn đối chiếu toàn bộ nội dung và thời điểm attemptedAt/submittedAt của lượt gửi đang theo dõi. Ưu tiên timestamp máy đọc được; khi Facebook chỉ hiển thị thời gian tương đối (ví dụ 51 phút), dùng khoảng thời gian tương ứng để đối chiếu. Bài cũ cùng nội dung không được chọn thay thế, cũng không lấy tùy ý bài đầu hoặc bài mới nhất khác nội dung. Nhiều bài cùng thời gian gần nhau hoặc không đọc được thời gian thì dừng và ghi chú, không bình luận. Liên kết đã lưu từ bộ đọc cũ phải được ràng buộc lại với lượt gửi trước lần tương tác đầu tiên. Sau khi chọn đúng bài mới, mới bấm Xem trong nhóm để thích/bình luận trong hộp bài. Đã kiểm tra mô phỏng bài mới/cũ trùng nội dung và trường hợp mơ hồ; chưa xác minh trực tiếp trên Facebook thật.

### Luồng hiện tại: sự kiện Đã đăng thành công → bài đầu tiên

Sau khi thống kê chuyển sang **Đã đăng thành công**, ứng dụng mở nhóm tương ứng, vào **Đã đăng** và xác nhận thứ tự **Mới nhất trước**. MCP cuộn tới thẻ đầu, bấm **Xem trong nhóm**, rồi thích và bình luận “Quan tâm đến vị trí thì ib mình nhé” trong chính hộp vừa mở. Việc đối chiếu nội dung thuộc bước xác minh trạng thái thống kê. Sau khi trạng thái đã được xác minh, bước tương tác dùng vị trí thẻ đầu và hộp vừa mở. Các lượt tương tác đã hoàn tất được ghi lại để tránh gửi lại.

### Sửa lỗi đã xác minh nhưng bước mở bài báo không khớp

Các bộ đọc ở bước chọn bài, lấy link và trong hộp bình luận dùng cùng quy tắc nối chữ inline, xuống dòng giữa block, emoji dạng ảnh và bỏ qua nút Xem thêm/Ẩn bớt như bộ đọc trạng thái. Không tự chèn khoảng trắng giữa các span liên tiếp (ví dụ SON + ION), không làm mất khoảng cách giữa đoạn văn. Sau khi mở rộng nội dung, chờ DOM cập nhật; nếu Facebook thay thẻ bài thì đánh dấu lại đúng thẻ đầu tiên và thử mở rộng thêm một lần. Bài thực sự khác nội dung vẫn bị chặn. Đã tái hiện lỗi cũ bằng kiểm tra thống kê đọc đúng nhưng selector đọc sai cùng DOM, và kiểm tra trọn luồng tải trễ/thay DOM/mở bài/thích/bình luận trên dữ liệu mô phỏng. Chưa xác minh trên Facebook thật. Bài đang chờ tương tác sẽ thử lại ở lần kiểm tra tiếp theo sau khi nạp bản sửa.
