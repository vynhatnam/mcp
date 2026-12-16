export async function api(path, data, method = 'POST') {
  const response = await fetch(`/api${path}`, data === undefined ? {} : { method, headers: { 'Content-Type':'application/json' }, body:JSON.stringify(data) });
  const type = response.headers.get('content-type') || '';
  if (!type.includes('application/json')) throw new Error('Chưa kết nối được FastAPI. Hãy chạy backend tại cổng 8000.');
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || result.detail || 'Không thực hiện được yêu cầu.');
  return result;
}
