"""Read group directories from XLSX without importing other workbook data."""
import io
import posixpath
import re
import unicodedata
from zipfile import ZipFile, BadZipFile
from xml.etree import ElementTree as ET
from .domain import groups

NS = {'m': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
RID = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id'


def folded(value):
    return ''.join(c for c in unicodedata.normalize('NFD', str(value)).lower().replace('đ', 'd') if not unicodedata.combining(c)).strip()


def categories(value):
    values = re.split(r'[,;\n]+', value) if isinstance(value, str) else value or []
    result = []
    for item in values:
        text = str(item).strip()[:80]
        if text and folded(text) not in {folded(x) for x in result}:
            result.append(text)
    if len(result) > 30:
        raise ValueError('Mỗi nhóm tối đa 30 danh mục.')
    return result


def infer_categories(name, explicit=''):
    result = categories(explicit)
    text = folded(name + ' ' + explicit)
    if re.search(r'\b(quan\s*9|q\.?\s*9)\b', text): result.append('Quận 9')
    if re.search(r'\b(co khi|mechanical|cnc)\b', text): result.append('Cơ khí')
    if re.search(r'\bthu duc\b', text): result.append('Thủ Đức')
    return categories(result)


def read_group_xlsx(content):
    if len(content) > 12 * 1024 * 1024:
        raise ValueError('File Excel tối đa 12 MB.')
    try:
        with ZipFile(io.BytesIO(content)) as archive:
            if sum(f.file_size for f in archive.infolist()) > 80 * 1024 * 1024:
                raise ValueError('File Excel giải nén quá lớn.')
            def xml(path):
                raw = archive.read(path)
                if b'<!DOCTYPE' in raw or b'<!ENTITY' in raw:
                    raise ValueError('XML không được hỗ trợ.')
                return ET.fromstring(raw)
            shared = [''.join(t.text or '' for t in cell.iter('{'+NS['m']+'}t')) for cell in xml('xl/sharedStrings.xml')] if 'xl/sharedStrings.xml' in archive.namelist() else []
            rels = {r.get('Id'): r.get('Target') for r in xml('xl/_rels/workbook.xml.rels')}
            result, skipped, duplicate = {}, 0, 0
            for sheet in xml('xl/workbook.xml').findall('m:sheets/m:sheet', NS):
                target = rels.get(sheet.get(RID), '')
                path = posixpath.normpath(target.lstrip('/') if target.startswith('/') else 'xl/'+target)
                if not path.startswith('xl/') or path not in archive.namelist(): continue
                root = xml(path)
                relation_path = posixpath.dirname(path)+'/_rels/'+posixpath.basename(path)+'.rels'
                links = {}
                if relation_path in archive.namelist():
                    targets = {r.get('Id'): r.get('Target') for r in xml(relation_path) if r.get('TargetMode') == 'External'}
                    links = {h.get('ref'): targets.get(h.get(RID), '') for h in root.findall('m:hyperlinks/m:hyperlink', NS)}
                columns = None
                for row in root.findall('m:sheetData/m:row', NS):
                    cells = {}
                    for cell in row.findall('m:c', NS):
                        ref = cell.get('r', '')
                        col = re.sub(r'\d', '', ref)
                        value = cell.findtext('m:v', '', NS)
                        if cell.get('t') == 's': value = shared[int(value)] if value else ''
                        elif cell.get('t') == 'inlineStr': value = ''.join(t.text or '' for t in cell.findall('.//m:t', NS))
                        cells[col] = (value.strip(), links.get(ref, ''))
                    header = {folded(value): col for col, (value, _) in cells.items()}
                    if 'group facebook' in header:
                        columns = (header['group facebook'], header['group facebook'], header.get('types') or header.get('danh muc'))
                        continue
                    if 'link' in header and ('ten' in header or 'ten nhom' in header):
                        columns = (header.get('ten nhom') or header['ten'], header['link'], header.get('types') or header.get('danh muc'))
                        continue
                    if columns is None: continue
                    name_col, link_col, type_col = columns
                    name = cells.get(name_col, ('',''))[0]
                    value, href = cells.get(link_col, ('',''))
                    candidate = href or value
                    if not candidate or not name: continue
                    try:
                        urls = groups(candidate)
                        if len(urls) != 1: raise ValueError('Not one group')
                    except ValueError:
                        skipped += 1
                        continue
                    url = urls[0]
                    tags = infer_categories(name, cells.get(type_col, ('',''))[0] if type_col else '')
                    source = {'sheet': sheet.get('name'), 'row': int(row.get('r', '0'))}
                    if url in result:
                        duplicate += 1
                        entry = result[url]
                        entry['categories'] = categories(entry['categories'] + tags)
                        entry['sources'].append(source)
                    else:
                        result[url] = {'url': url, 'name': name[:200], 'categories': tags, 'sources': [source]}
            if not result: raise ValueError('Không tìm thấy bảng nhóm có cột GROUP FACEBOOK hoặc Tên / Link.')
            counts = {}
            for entry in result.values():
                for tag in entry['categories'] or ['Chưa phân loại']:
                    counts[tag] = counts.get(tag, 0) + 1
            return {'entries': list(result.values()), 'duplicates': duplicate, 'skipped': skipped, 'categories': counts}
    except (BadZipFile, KeyError, ET.ParseError, IndexError) as error:
        raise ValueError('Không đọc được XLSX hợp lệ. Hãy lưu lại file dạng .xlsx.') from error
