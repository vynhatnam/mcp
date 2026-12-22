import io
import json
import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile
from xml.sax.saxutils import escape
from fastapi.testclient import TestClient
from backend.group_import import read_group_xlsx
from backend.main import create_app
from backend.store import Store


def workbook():
    buf=io.BytesIO()
    with ZipFile(buf,'w') as z:
        z.writestr('xl/workbook.xml','<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="FB" r:id="rId1"/></sheets></workbook>')
        z.writestr('xl/_rels/workbook.xml.rels','<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>')
        def row(num,values):
            return '<row r="'+str(num)+'">'+''.join(f'<c r="{col}{num}" t="inlineStr"><is><t>{escape(text)}</t></is></c>' for col,text in values.items())+'</row>'
        rows=row(1,{'C':'GROUP FACEBOOK','D':'TYPES'})+row(2,{'C':'Việc làm Quận 9 - Cơ khí','D':'Cơ khí'})+row(3,{'C':'Việc làm Q9','D':'QA/QC'})+row(4,{'C':'Bài cũ'})
        z.writestr('xl/worksheets/sheet1.xml','<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetData>'+rows+'</sheetData><hyperlinks><hyperlink ref="C2" r:id="a"/><hyperlink ref="C3" r:id="b"/><hyperlink ref="C4" r:id="c"/></hyperlinks></worksheet>')
        z.writestr('xl/worksheets/_rels/sheet1.xml.rels','<Relationships><Relationship Id="a" TargetMode="External" Target="https://facebook.com/groups/123/?ref=share"/><Relationship Id="b" TargetMode="External" Target="https://www.facebook.com/groups/123/"/><Relationship Id="c" TargetMode="External" Target="https://www.facebook.com/groups/123/posts/45/"/></Relationships>')
    return buf.getvalue()


class GroupImportTests(unittest.TestCase):
    def test_snapshot_merges_into_existing_library_only_once(self):
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / 'groups.json'
            urls = [f'https://www.facebook.com/groups/{i}/' for i in range(4)]
            store = Store(folder)
            try:
                store.remember_groups(urls[:3])
                local = {g['url']: g for g in store.groups}
                local[urls[0]].update(name='Tên riêng', categories=['Cơ khí'])
                local[urls[1]]['active'] = False
                store.save()
            finally:
                store.close()
            source.write_text(json.dumps([
                dict(id=str(i), url=urls[i], name='Tên chung', active=True, categories=['Cơ khí', 'Quận 9'])
                for i in (0, 1, 3)
            ]), encoding='utf-8')
            store = Store(folder, group_snapshot=source)
            try:
                merged = {g['url']: g for g in store.groups}
                self.assertEqual(set(merged), set(urls))
                self.assertEqual(merged[urls[0]]['name'], 'Tên riêng')
                self.assertEqual(merged[urls[0]]['categories'], ['Cơ khí', 'Quận 9'])
                self.assertFalse(merged[urls[1]]['active'])
                merged[urls[0]]['categories'] = []
                store.save()
            finally:
                store.close()
            store = Store(folder, group_snapshot=source)
            try:
                self.assertEqual(len(store.groups), 4)
                self.assertEqual(store.find_group(local[urls[0]]['id'])['categories'], [])
            finally:
                store.close()

    def test_bulk_assign_creates_named_collection_without_changing_group_names_or_posts(self):
        class Browser:
            def close(self):pass
        with tempfile.TemporaryDirectory() as folder:
            with TestClient(create_app(folder,Browser(),run_scheduler=False)) as client:
                a=client.post('/api/groups',json={'url':'https://facebook.com/groups/1/','name':'Nhóm A','categories':['Cơ khí']}).json()['group']
                b=client.post('/api/groups',json={'url':'https://facebook.com/groups/2/','name':'Nhóm B'}).json()['group']
                endpoint='/api/groups/categories/assign'
                response=client.post(endpoint,json={'groupIds':[a['id'],b['id'],a['id']],'name':' Quận 9 '})
                self.assertEqual(response.status_code,200,response.text)
                self.assertEqual(response.json(),{'category':'Quận 9','count':2})
                state=client.get('/api/state').json();by_id={g['id']:g for g in state['groups']}
                self.assertEqual(by_id[a['id']]['name'],'Nhóm A')
                self.assertEqual(by_id[a['id']]['categories'],['Cơ khí','Quận 9'])
                self.assertEqual(by_id[b['id']]['categories'],['Quận 9'])
                self.assertEqual(state['posts'],[])
                response=client.post(endpoint,json={'groupIds':[a['id']],'name':'quận 9'})
                self.assertEqual(response.json()['category'],'Quận 9')
                response=client.post(endpoint,json={'groupIds':[a['id'],'missing'],'name':'Must not partially save'})
                self.assertEqual(response.status_code,404)
                self.assertNotIn('Must not partially save',client.get('/api/state').json()['groups'][1]['categories'])
                self.assertEqual(client.post(endpoint,json={'groupIds':[],'name':'X'}).status_code,422)
                self.assertEqual(client.post(endpoint,json={'groupIds':[a['id']],'name':'  '}).status_code,400)
            store=Store(folder)
            self.assertTrue(all('Quận 9' in g['categories'] for g in store.groups))
            store.close()

    def test_links_hidden_in_cells_merge_duplicates_and_do_not_import_post_links(self):
        result=read_group_xlsx(workbook())
        self.assertEqual(len(result['entries']),1)
        self.assertEqual(result['duplicates'],1)
        self.assertEqual(result['skipped'],1)
        self.assertEqual(set(result['entries'][0]['categories']),{'Quận 9','Cơ khí','QA/QC'})
        self.assertEqual(result['entries'][0]['url'],'https://www.facebook.com/groups/123/')
        with self.assertRaises(ValueError):read_group_xlsx(b'not a workbook')

    def test_staged_import_applies_once_and_preserves_manual_name_and_category_edits(self):
        with tempfile.TemporaryDirectory() as folder:
            store=Store(folder)
            store.remember_groups(['https://www.facebook.com/groups/123/'])
            store.groups[0].update(name='Tên đã sửa',nameSource='manual')
            store.save();store.close()
            staged=Path(folder)/'group-imports';staged.mkdir()
            (staged/'sample.json').write_text(json.dumps(read_group_xlsx(workbook())),encoding='utf-8')
            store=Store(folder)
            self.assertEqual(len(store.groups),1)
            self.assertEqual(store.groups[0]['name'],'Tên đã sửa')
            self.assertIn('Quận 9',store.groups[0]['categories'])
            store.groups[0]['categories']=[];store.save();store.close()
            store=Store(folder)
            self.assertEqual(store.groups[0]['categories'],[])
            store.close()

    def test_excel_api_preview_does_not_save_and_import_keeps_existing_post_destinations(self):
        class Browser:
            def close(self):pass
        with tempfile.TemporaryDirectory() as folder:
            with TestClient(create_app(folder,Browser(),run_scheduler=False)) as client:
                response=client.post('/api/groups/excel/preview',content=workbook(),headers={'Content-Type':'application/octet-stream'})
                self.assertEqual(response.status_code,200,response.text)
                self.assertEqual(response.json()['total'],1)
                self.assertEqual(client.get('/api/state').json()['groups'],[])
                response=client.post('/api/groups/excel/import',content=workbook(),headers={'Content-Type':'application/octet-stream'})
                self.assertEqual(response.status_code,200,response.text)
                group=client.get('/api/state').json()['groups'][0]
                self.assertIn('Quận 9',group['categories'])
                response=client.put('/api/groups/'+group['id'],json={'name':'New name','categories':'Quận 9, Cơ khí'})
                self.assertEqual(response.status_code,200)
                self.assertEqual(response.json()['group']['categories'],['Quận 9','Cơ khí'])
                self.assertEqual(client.get('/api/state').json()['posts'],[])
