# Generate the selection alignment fixture (requires reportlab).
from pathlib import Path
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.pdfgen import canvas

pdfmetrics.registerFont(UnicodeCIDFont("HeiseiKakuGo-W5"))
output = Path(__file__).resolve().parents[1] / "tests/fixtures/pdf-spacing.pdf"
pdf = canvas.Canvas(str(output), pagesize=(900, 300), invariant=1)
pdf.setFont("HeiseiKakuGo-W5", 20)
pdf.drawString(30, 230, "あ、。あ、。 あ、。あ、。 あ、。あ、。 あ、。あ、。")
pdf.setFont("Helvetica", 20)
pdf.drawString(30, 170, "This is, English. Spaces, punctuation. Next characters.")
pdf.save()
