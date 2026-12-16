# Recruit Studio — Vite frontend + FastAPI backend

Ứng dụng local quản lý bài tuyển dụng, nhiều nhóm Facebook, duyệt bài, lịch đăng tháng và thống kê kết quả gửi.

## Cấu trúc

- frontend/: giao diện Vite, chạy bằng npm run dev, cổng 5173.
- backend/: FastAPI, môi trường Python backend/.venv, cổng 8000.
- backend/browser_worker.mjs, mcp-bridge.mjs, facebook.mjs: cầu nối Playwright MCP do FastAPI điều khiển, chỉ khởi chạy khi đăng nhập hoặc đăng bài.
- data/recruit.sqlite3: SQLite lưu bài, lịch và kết quả từng nhóm.
- data/browser/: profile Edge dành riêng cho Facebook. Không chia sẻ thư mục data.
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
2. Tạo bài mới: nhập nguyên văn nội dung và chọn nhóm. Từ 1–3 nhóm dùng Đăng 1 lần; từ 4 nhóm dùng Rải tự động. Cả hai nghỉ 3 phút từ lúc lần gửi trước hoàn tất. Link nhóm trùng được gộp.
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

- 1–3 nhóm: Đăng 1 lần, gửi lần lượt, nghỉ 3 phút giữa các nhóm.
- Từ 4 nhóm: Rải tự động ở các khung 11:45, 17:30, 20:30 theo giờ Việt Nam. Mỗi khung tối đa 4 lượt, nghỉ cố định 3 phút, trong phiên 30 phút kể từ giờ bắt đầu khung. Nếu lỡ phiên thì chờ khung tiếp theo, không chạy bù hàng loạt.
- Giới hạn chung tối đa 12 lượt gửi/ngày cho một phiên Facebook, áp dụng trên tất cả bài. Lịch sử bài đã xóa và lần gửi chưa rõ kết quả vẫn tính vào giới hạn; tạo bài mới không làm mới hạn mức.
- Hết lượt trong khung hoặc trong ngày: phần còn lại tự chuyển sang khung/ngày tiếp theo sau khi bạn đã xác nhận cho phép chạy. Ví dụ danh sách 13 nhóm từ trước 11:45: tối đa 4 lượt ở mỗi khung hôm nay, nhóm thứ 13 ở khung tiếp theo của ngày mai.
- Khi lên lịch từ 4 nhóm, ngày/giờ bạn nhập là thời điểm bắt đầu sớm nhất; hệ thống lưu khung phù hợp tiếp theo. Bạn có thể hủy lịch trên chi tiết bài.
- Vẫn cần duyệt và cho phép chạy. Khi gặp lỗi hoặc thông báo hạn chế thì dừng, không tự thử lại. Máy chủ cần hoạt động khi đến lịch.
- Lịch này là chính sách vận hành ứng dụng, không bảo đảm tránh bị Facebook đánh dấu spam.

Kiểm tra bao gồm chuyển chế độ 3/4 nhóm, múi giờ, khoảng nghỉ sau khi gửi xong, giới hạn chung 12 lượt, tối đa 4 lượt mỗi khung và chuyển 13 nhóm sang ngày tiếp theo. Sau cập nhật, tự khởi động lại FastAPI và Ctrl+F5 frontend.

## MCP tự kiểm tra bài được duyệt trong nhóm

Sau mỗi lần gửi, ứng dụng thử lấy link và trạng thái bài qua giao diện Facebook. Khi phiên MCP đang mở và hàng chờ nghỉ, backend kiểm tra lại từng bài chưa xác nhận, tối đa một lượt mỗi bài trong 15 phút. Không tự mở lại trình duyệt đã đóng. Có nút Kiểm tra bằng MCP ở chi tiết bài và mục Nhóm đã lưu, kể cả lịch sử bài đã xóa khỏi danh sách.

Chỉ tự mở khóa khi nhìn thấy bài khớp toàn bộ nội dung, tài khoản tác giả, thời điểm gửi, link bài trong đúng nhóm và chức năng thảo luận, không có nhãn chờ duyệt trên bài. Nếu có link đã lưu thì mã bài phải khớp. Lần kiểm tra không đọc được thời điểm máy hiểu được, nội dung bị rút gọn, bài chưa tải, hết phiên đăng nhập, bài bị từ chối/xóa hoặc Facebook thay đổi DOM đều cho kết quả chưa xác định và giữ nguyên khóa. Không coi việc bài biến mất khỏi hàng chờ là bằng chứng đã duyệt.

Các bài cũ thiếu thời điểm gửi chính xác hoặc link có thể cần xác nhận thủ công. Không bảo đảm đọc được mọi giao diện Facebook. Kết quả kiểm tra và link bằng chứng lưu vào từng nhóm của bài. Sau lỗi gửi chưa rõ, chỉ khi tìm đúng bài bằng bằng chứng mới xác nhận là đã gửi. Kiểm tra không gửi lại bài.

Tính năng đã kiểm tra bằng dữ liệu giả lập và kiểm tra parser/DOM, chưa xác minh với một bài đang chờ duyệt thật trên tài khoản của người dùng. Tự khởi động lại backend để áp dụng; Ctrl+F5 frontend. Không có dịch vụ ứng dụng nào được khởi động trong lần triển khai này.

### Sửa nhận diện bài chờ duyệt

Kiểm tra MCP đọc bảng tin/link bài, sau đó nếu chưa xác định thì mở lần lượt /groups/<group>/my_pending_content/ và /groups/<group>/my_declined_content/. Đây là các đường dẫn đã quan sát trực tiếp trên phiên Facebook của người dùng. Bộ đọc mở rộng nội dung và đối chiếu toàn bộ bài, gồm emoji hiển thị bằng ảnh. Bài khớp duy nhất trong mục Đang chờ được ghi nhận pending; trong mục Bị từ chối được ghi nhận rejected. Không cần permalink công khai cho hai trạng thái này. Không suy ra đã duyệt từ trang Nội dung của bạn hoặc từ số đếm trên menu. Nhiều bài giống nội dung hoặc không đọc được toàn bộ text vẫn giữ trạng thái chưa xác định.

Thống kê có ô Bị nhóm từ chối, bộ lọc và trạng thái tương ứng trong chi tiết bài. Bài bị từ chối vẫn giữ khóa nhóm, không tự đăng lại. Đã kiểm tra lưu kết quả backend, thống kê frontend và DOM mô phỏng trong trình duyệt Edge cô lập, gồm emoji dạng ảnh, bài trùng, bài rút gọn, số đếm menu và đường dẫn sai. Cần khởi động lại backend để nạp worker mới rồi bấm Kiểm tra bằng MCP để xác minh lại bài thật; lần sửa này không khởi động dịch vụ hoặc sửa trạng thái dữ liệu thật theo ảnh.

### Theo dõi đủ bốn mục Facebook

Mỗi lượt kiểm tra đọc cả my_pending_content, my_posted_content, my_declined_content và my_removed_content của đúng nhóm. Chỉ cập nhật khi tìm thấy duy nhất đầy đủ nội dung bài trong một mục: Đang chờ, Đã đăng thành công, Bị nhóm từ chối hoặc Đã gỡ. Nội dung trùng nhiều mục, bị rút gọn hoặc không tải được sẽ trả về chưa xác định, giữ kết quả đã xác minh trước đó và ghi chú lần kiểm tra. Bài đã đăng vẫn được kiểm tra định kỳ khi MCP đang mở để phát hiện chuyển sang Đã gỡ. Bị từ chối/đã gỡ không tự gửi lại và tiếp tục khóa nhóm. Cần khởi động lại backend và tải lại frontend để áp dụng. Các kiểm tra dùng dữ liệu mô phỏng, chưa xác minh đủ bốn mục bằng bài thật.

### Tự thích và bình luận sau xác minh

Khi xác minh bài đã đăng, ứng dụng chỉ thích và bình luận nếu có link/mã bài cụ thể trong đúng nhóm. Nội dung cố định: “Quan tâm đến vị trí thì ib mình nhé”. Worker mở đúng permalink và đối chiếu lại tác giả, toàn bộ nội dung và thời điểm gửi trước thao tác. Chưa đủ bằng chứng thì dừng, không tương tác bài khác. Không tương tác bài đang chờ, bị từ chối, đã gỡ hoặc bài đã xóa local.

Lượt tương tác được ghi vào dữ liệu trước khi thao tác và không tự thử lại nếu bị ngắt hoặc chưa rõ kết quả. Nếu bài đã thích thì không bấm bỏ thích; nếu thấy bình luận cùng nội dung thì không gửi thêm. Chi tiết bài hiển thị ghi chú kết quả. Kiểm tra mô phỏng trong trình duyệt riêng đã chạy; chưa xác minh chức năng bằng thao tác trên Facebook thật. Khởi động lại backend và tải lại frontend để áp dụng. Kiểm tra bằng MCP giờ có thể thực hiện thích/bình luận sau khi xác minh thành công.
