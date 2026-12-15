# Renders media/demo.gif from terminal.html and the real output of `plant demo`.
# Run from the repo root after `npm run build`:  python3 media/src/record.py
# Needs: pip install playwright && playwright install chromium; brew install ffmpeg.
import asyncio, os, subprocess, tempfile
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
W, H, FPS, SECONDS = 1000, 940, 12, 9.5

async def main():
    out = subprocess.run(["node", "dist/cli.js", "demo"], cwd=ROOT, capture_output=True, text=True,
                         env={**os.environ, "NO_COLOR": "1"}).stdout
    frames = tempfile.mkdtemp()
    async with async_playwright() as p:
        b = await p.chromium.launch(channel=os.environ.get("PW_CHANNEL"))  # PW_CHANNEL=chrome uses installed Chrome
        page = await b.new_page(viewport={"width": W, "height": H})
        await page.goto("file://" + os.path.join(ROOT, "media/src/terminal.html"))
        await page.wait_for_timeout(800)  # font
        await page.evaluate("t => setOutput(t)", out)
        for i in range(int(SECONDS * FPS)):
            await page.evaluate(f"render({i / FPS})")
            await page.screenshot(path=f"{frames}/{i:04d}.png")
        await b.close()
    gif = os.path.join(ROOT, "media/demo.gif")
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-framerate", str(FPS), "-i", f"{frames}/%04d.png",
                    "-vf", "split[a][b];[a]palettegen=max_colors=64:stats_mode=full[p];[b][p]paletteuse=dither=none",
                    "-loop", "0", gif], check=True)
    print(gif)

asyncio.run(main())
