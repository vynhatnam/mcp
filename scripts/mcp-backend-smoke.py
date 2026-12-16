"""Real Python -> Node -> MCP check, using only an isolated local browser tab."""
import asyncio
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from backend.browser import BrowserClient


async def main():
    client = BrowserClient(headless=True, isolated=True)
    try:
        result = await client.call('diagnostic')
        assert result.get('ok') is True
        assert result.get('data') == {'connected': True, 'inputValue': 'MCP OK'}
        print(json.dumps(result, ensure_ascii=False))
        print('PASS: Python backend -> Node worker -> real MCP -> isolated Edge -> local input. No Facebook requests or posts.')
    finally:
        await asyncio.to_thread(client.close)


if __name__ == '__main__':
    asyncio.run(main())
