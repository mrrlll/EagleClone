"""Verify actual Firefox selection, clipboard copy, and paste of an exported PDF."""

import json
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright


def copy_and_paste(page):
    page.keyboard.press("Control+c")
    page.evaluate("""() => {
        const input = document.createElement("textarea");
        document.body.append(input);
        input.style.position = "fixed";
        input.style.inset = "0 auto auto 0";
        input.focus({ preventScroll: true });
    }""")
    page.keyboard.press("Control+v")
    return page.evaluate("""() => {
        const input = document.querySelector("textarea");
        const value = input.value;
        input.remove();
        return value;
    }""")


with sync_playwright() as playwright:
    browser = playwright.firefox.launch()
    try:
        page = browser.new_page(viewport={"width": 1050, "height": 1020})
        page.goto(Path(sys.argv[1]).resolve().as_uri())
        expected = json.loads(sys.stdin.buffer.read())["expectedCopy"]
        page.evaluate("""() => {
            const input = document.createElement("textarea");
            input.style.position = "fixed";
            input.value = "clipboard sentinel";
            document.body.append(input);
            input.select();
        }""")
        page.keyboard.press("Control+c")
        page.locator("textarea").evaluate("(input) => input.remove()")
        page.keyboard.press("Control+a")
        actual = copy_and_paste(page)
        assert actual == expected, (len(actual), len(expected), repr(actual[-105:]))

        start, end = page.evaluate("""() => {
            const section = [...document.querySelectorAll("section")].at(-2);
            section.scrollIntoView();
            function point(character, offset) {
                const run = [...document.querySelectorAll("span[data-angle]")]
                    .find(span => span.textContent.startsWith(character));
                const range = document.createRange();
                const nodes = document.createTreeWalker(run, NodeFilter.SHOW_TEXT);
                let node;
                while ((node = nodes.nextNode()) && offset > node.length)
                    offset -= node.length;
                range.setStart(node, offset);
                range.collapse(true);
                const rect = range.getBoundingClientRect();
                return { x: rect.x, y: rect.y + rect.height / 2 };
            }
            return [point("あ", 4), point("え", 12)];
        }""")
        page.mouse.move(**start)
        page.mouse.down()
        page.mouse.move(**end, steps=20)
        page.mouse.up()
        page.wait_for_function("""() => {
            const selection = getSelection();
            return selection.focusNode?.parentElement?.closest("article")
                === document.querySelector("article:last-child");
        }""")
        expected = "あ" * 16 + "い" * 20 + "う" * 20 + "え" * 12
        actual = copy_and_paste(page)
        assert actual == expected, (repr(actual), repr(expected))
        english = page.evaluate("""() => {
            const section = document.querySelectorAll("section")[2];
            section.scrollIntoView();
            const { x, y } = section.getBoundingClientRect();
            return { x, y };
        }""")
        for x, word in [(54, "investigators"), (78, "investigators"),
                        (94, "investigators"), (125, "walked"), (233, "harbour")]:
            page.evaluate("getSelection().removeAllRanges()")
            page.mouse.dblclick(english["x"] + x * 4 / 3, english["y"] + 48)
            assert page.evaluate("getSelection().toString().trim()") == word
            assert copy_and_paste(page).strip() == word
        result = f"Firefox {browser.version} で全文・複数行のページまたぎ・英単語を選択して貼り付け"
        sys.stdout.buffer.write(result.encode("utf-8") + b"\n")
    finally:
        browser.close()
