"""Validate read-only browser observations before releasing a group lock."""
import re
from urllib.parse import urlparse
from .domain import now_iso


def canonical_post_url(link, group_url):
    if not isinstance(link, str): return None
    url = urlparse(link)
    group = urlparse(group_url).path.strip('/').split('/')[-1]
    match = re.fullmatch(r'/groups/' + re.escape(group) + r'/(?:posts|permalink)/(\d+)/?', url.path)
    if url.scheme == 'https' and url.netloc in {'facebook.com', 'www.facebook.com', 'm.facebook.com'} and match:
        return f'https://www.facebook.com/groups/{group}/posts/{match[1]}/'
    return None


def apply_observation(target, result):
    status = result.get('status', 'unknown')
    target['approvalCheckedAt'] = now_iso()
    target['approvalCheckNote'] = str(result.get('reason') or 'Chưa xác định được trạng thái bài.')[:1200]
    link = result.get('postUrl')
    if status in {'pending', 'approved', 'rejected', 'removed'} and result.get('evidence') == 'own_content_' + status and result.get('groupUrl') == target['url']:
        target.update(facebookApproval=status, approvalCheckStatus=status, facebookApprovalSource='mcp_observation')
        if status == 'rejected':
            target['everRejected'] = True
        if isinstance(link, str):
            group = urlparse(target['url']).path.strip('/').split('/')[-1]
            parsed = urlparse(link)
            if (parsed.scheme == 'https' and parsed.netloc == 'www.facebook.com'
                    and re.fullmatch(r'/groups/' + re.escape(group) + r'/posts/\d+/?', parsed.path)
                    and (not target.get('facebookPostUrl') or target['facebookPostUrl'].rstrip('/') == link.rstrip('/'))):
                target['facebookPostUrl'] = link
        if status == 'approved':
            target.update(facebookApprovedAt=now_iso())
            if target['status'] == 'uncertain':
                target.update(status='submitted', submittedAt=target.get('submittedAt') or target.get('attemptedAt') or now_iso(), error=None)
        else:
            target.pop('facebookApprovedAt', None)
        return
    valid = False
    if isinstance(link, str):
        url = urlparse(link)
        group = urlparse(target['url']).path.strip('/').split('/')[-1]
        valid = (url.scheme == 'https' and url.netloc in {'facebook.com', 'www.facebook.com', 'm.facebook.com'}
                 and re.fullmatch(r'/groups/' + re.escape(group) + r'/(posts|permalink)/\d+/?', url.path) is not None)
        if valid and target.get('facebookPostUrl'):
            valid = target['facebookPostUrl'].rstrip('/').split('/')[-1] == url.path.rstrip('/').split('/')[-1]
    if status in {'approved', 'pending'} and valid:
        target['facebookPostUrl'] = link
        target['facebookApproval'] = status
        if target['status'] == 'uncertain':
            target.update(status='submitted', submittedAt=target.get('submittedAt') or target.get('attemptedAt') or now_iso(), error=None)
        if status == 'approved':
            target.update(facebookApprovedAt=now_iso(), facebookApprovalSource='mcp_observation')
    else:
        target['approvalCheckStatus'] = 'unknown'
        return
    target['approvalCheckStatus'] = status
