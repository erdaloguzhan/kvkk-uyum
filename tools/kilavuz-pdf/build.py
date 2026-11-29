import re,html,sys
body=open('body.html').read()
logo=open('logo.b64').read()
toc=''.join(f'<li><a href="#{i}">{html.unescape(re.sub("<.*?>","",x))}</a></li>' for i,x in re.findall(r'<h2 id="([^"]+)">(.*?)</h2>',body))
doc=f'''<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>KVK Uyum Yönetim Sistemi — Kullanım Kılavuzu</title>
<style>
@page {{ size:A4; margin:20mm 18mm 20mm 18mm; }}
body {{ font-family:"DejaVu Sans","Liberation Sans",Arial,sans-serif; font-size:10.2pt; line-height:1.5; color:#1f2933; }}
.cover {{ height:250mm; display:flex; flex-direction:column; justify-content:center; page-break-after:always; }}
.cover img {{ width:62mm; margin-bottom:22mm; }}
.cover .sys {{ font-size:13pt; color:#3b5a85; letter-spacing:.02em; }}
.cover h1 {{ font-size:30pt; margin:4mm 0 10mm; color:#12355b; border:0; }}
.cover .meta {{ font-size:10.5pt; color:#52606d; line-height:1.8; border-top:2px solid #12355b; padding-top:6mm; width:120mm; }}
.toc {{ page-break-after:always; }}
.toc h2 {{ border:0; }}
.toc ol {{ list-style:none; padding:0; font-size:11.5pt; line-height:2.1; }}
.toc a {{ color:#12355b; text-decoration:none; }}
h2 {{ font-size:15pt; color:#12355b; border-bottom:1.5px solid #c9d6e3; padding-bottom:2mm; margin-top:9mm; page-break-after:avoid; }}
.content h2 {{ page-break-before:always; margin-top:0; }}
.content h2:first-child {{ page-break-before:auto; }}
h3 {{ font-size:11.8pt; color:#1d4e89; margin:6mm 0 2mm; page-break-after:avoid; }}
p {{ margin:2mm 0; }}
ul,ol {{ margin:2mm 0; padding-left:7mm; }} li {{ margin:1mm 0; }}
table {{ border-collapse:collapse; width:100%; margin:3mm 0; font-size:9.2pt; page-break-inside:auto; }}
tr {{ page-break-inside:avoid; }}
th {{ background:#e7eef6; color:#12355b; text-align:left; }}
th,td {{ border:1px solid #c9d6e3; padding:1.6mm 2.2mm; vertical-align:top; }}
code {{ font-size:9pt; background:#f1f4f8; padding:0 1mm; }}
a {{ color:#1d4e89; }}
</style></head><body>
<section class="cover"><img src="data:image/png;base64,{logo}" alt="Bi Artı Danışmanlık">
<div class="sys">KVK Uyum Yönetim Sistemi</div><h1>Kullanım Kılavuzu</h1>
<div class="meta">KVKK Sorumlusu, Yönetici ve çalışanlar için<br>Sürüm tarihi: 29.11.2026<br>https://kvkuyum.com.tr · Bi Artı Danışmanlık</div></section>
<section class="toc"><h2>İçindekiler</h2><ol>{toc}</ol></section>
<section class="content">{body}</section></body></html>'''
open('kilavuz.html','w').write(doc)
