const fs = require("fs")
const file = process.argv[2] || "../../tmp-revenue-llm.json"
const r = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""))
console.log("SYN", r.synthetic.filter((x) => x.ok).length + "/" + r.synthetic.length)
r.synthetic.forEach((x) => console.log(x.ok ? "ok " : "XX ", x.name, "esp=", x.esperado, "got=", x.extraido, "|", x.faixa || "", "|", x.fonte || "", x.rejeitado || ""))
for (const k of ["prev10", "new10"]) {
  console.log("==", k)
  r[k].forEach((x, i) =>
    console.log(
      i + 1 + " " + x.name + " ..." + String(x.phone).slice(-6) + " => " + x.extraido + " | " + (x.faixa || "") + " | fonte=" + JSON.stringify(x.fonte) + " | rej=" + x.rejeitado + "\n    LEAD: " + JSON.stringify(x.lead_snippets || x.erro),
    ),
  )
}
