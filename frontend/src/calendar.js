export const timezone = 'Asia/Ho_Chi_Minh';
export const dayKey = value => new Intl.DateTimeFormat('en-CA', { timeZone:timezone, year:'numeric',month:'2-digit',day:'2-digit' }).format(new Date(value));
export const timeLabel = value => new Intl.DateTimeFormat('vi-VN', {timeZone:timezone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(value));
export const dateLabel = value => value ? new Intl.DateTimeFormat('vi-VN', {timeZone:timezone,day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'}).format(new Date(value)) : '—';
export function monthCells(year,month) {
  const start=new Date(Date.UTC(year,month,1,5));
  const offset=start.getUTCDay(); const result=[];
  for(let i=0;i<42;i++){
    const date=new Date(Date.UTC(year,month,1-offset+i,5));
    result.push({key:date.toISOString().slice(0,10),day:date.getUTCDate(),outside:date.getUTCMonth()!==month});
  }
  return result;
}
