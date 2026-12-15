/* ============================================================
   Ventana flotante "Enfócate" (Document Picture-in-Picture).

   Abre una ventanita que queda ENCIMA de todas las ventanas, también
   fuera del navegador (Excel, Word, correo…), con la tarea pendiente en
   la que toca enfocarse, las que siguen, un botón para marcarla como
   hecha y un temporizador de enfoque de 25 minutos.

   Funciona en Chrome y Edge de escritorio (versión 116 o superior).
   En el celular y en otros navegadores el botón no aparece.
   La ventana vive mientras la pestaña de Tareas siga abierta (puede
   estar en segundo plano); si se cierra o recarga la pestaña, se cierra.

   No lee Firebase por su cuenta: index.html le pasa las tareas que ya
   tiene en memoria y la función para marcarlas, así que usa la misma
   sesión y las mismas reglas de seguridad.
   ============================================================ */

const MIN_ENFOQUE = 25;

const CSS = `
*{box-sizing:border-box}
html,body{margin:0;height:100%}
body{font-family:"Outfit",system-ui,sans-serif;background:#06112D;color:#fff;font-size:14px;line-height:1.35;
  display:flex;flex-direction:column;padding:12px 14px;gap:10px;overflow:auto}
body.tiempo{animation:aviso 1s ease-in-out 3;background:#B4492A}
@keyframes aviso{50%{background:#FF9575}}
.top{display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:12px;color:#BDC4D8}
.etq{text-transform:uppercase;letter-spacing:.08em;font-weight:700;color:#FF9575}
.titulo{font-size:19px;font-weight:700;margin:0;word-break:break-word}
.meta{font-size:12px;color:#BDC4D8;margin-top:2px}
.meta .atr{color:#FFB59E;font-weight:600}
.notas{font-size:12px;color:#DCE0EB;margin-top:4px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.acc{display:flex;gap:6px;flex-wrap:wrap}
button{font:inherit;border:0;border-radius:10px;padding:7px 12px;cursor:pointer;font-weight:600;min-height:34px}
button:disabled{opacity:.6;cursor:default}
.hecha{background:#FF9575;color:#06112D}
.hecha:hover:not(:disabled){background:#FF8460}
.sec{background:#1B2645;color:#fff}
.sec:hover:not(:disabled){background:#27345A}
.sec.activo{background:#E7F9F4;color:#06112D}
.desp{font-size:12px;color:#BDC4D8;border-top:1px solid #1B2645;padding-top:8px}
.desp ol{margin:4px 0 0;padding-left:18px}
.desp li{margin:2px 0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.vacio{flex:1;display:grid;place-items:center;text-align:center;font-size:16px;font-weight:600}
.vacio small{display:block;font-weight:400;color:#BDC4D8;margin-top:4px;font-size:12px}
.err{color:#FFB59E;font-size:12px;min-height:0}
`;

const pad = n => (n < 10 ? "0" : "") + n;
const corta = s => { const p = s.split("-"); return p[2] + "/" + p[1]; };

/**
 * @param {object} op
 * @param {() => ({hoy: Array, atrasadas: Array}|null)} op.obtenerPendientes
 *   hoy: pendientes de hoy; atrasadas: grupos { it, dias } (it = el día más reciente).
 *   Cada it es { key, date, s, occ } tal como lo usa index.html.
 * @param {(it) => Promise<boolean>} op.marcarHecha
 * @param {(it) => string} op.tituloDe
 * @param {() => void} [op.alCambiar]  se llama al abrir o cerrar la ventana
 */
export function crearVentanaFlotante({ obtenerPendientes, marcarHecha, tituloDe, alCambiar }) {
  const soportada = typeof window !== "undefined" && "documentPictureInPicture" in window;
  let pip = null;                 // ventana flotante abierta
  const saltadas = [];            // claves que se pasaron con "Siguiente" (solo en esta ventana)
  let finEnfoque = 0, reloj = null, guardando = false, error = "", segundos = 0;

  function lista() {
    const d = obtenerPendientes();
    if (!d) return [];
    const items = d.hoy.map(it => ({ it, atrasada: false, dias: 1 }))
      .concat(d.atrasadas.map(g => ({ it: g.it, atrasada: true, dias: g.dias })));
    // las que se pasaron con "Siguiente" van al final, en el orden en que se pasaron
    const pos = x => saltadas.indexOf(x.it.key);
    return items.filter(x => pos(x) < 0).concat(items.filter(x => pos(x) >= 0).sort((a, b) => pos(a) - pos(b)));
  }

  function pintar() {
    if (!pip) return;
    const D = pip.document;
    const h = (tag, attrs, ...kids) => {
      const el = D.createElement(tag);
      for (const k in (attrs || {})) {
        const v = attrs[k];
        if (v === null || v === undefined || v === false) continue;
        if (k === "class") el.className = v;
        else if (k.slice(0, 2) === "on") el.addEventListener(k.slice(2), v);
        else el.setAttribute(k, v === true ? "" : v);
      }
      kids.flat().forEach(c => { if (c !== null && c !== undefined && c !== false) el.appendChild(typeof c === "string" ? D.createTextNode(c) : c); });
      return el;
    };
    const items = lista();
    const nHoy = items.filter(x => !x.atrasada).length, nAtr = items.length - nHoy;
    const b = D.body;
    b.textContent = "";

    const resumen = [nHoy + (nHoy === 1 ? " pendiente hoy" : " pendientes hoy")];
    if (nAtr) resumen.push(nAtr + (nAtr === 1 ? " atrasada" : " atrasadas"));
    b.appendChild(h("div", { class: "top" }, h("span", { class: "etq" }, "Enfócate en"), h("span", null, resumen.join(" · "))));

    if (!items.length) {
      b.appendChild(h("div", { class: "vacio" }, h("div", null, "¡Todo al día! 🎉", h("small", null, "No tienes tareas pendientes hoy."))));
      return;
    }

    const x = items[0], it = x.it;
    const meta = x.atrasada
      ? h("div", { class: "meta" }, h("span", { class: "atr" }, "Atrasada del " + corta(it.date)), x.dias > 1 ? " · " + x.dias + " días sin marcar" : "")
      : h("div", { class: "meta" }, "Para hoy");
    b.appendChild(h("div", null, h("h1", { class: "titulo" }, tituloDe(it)), meta,
      it.s.notes ? h("div", { class: "notas" }, it.s.notes) : null));

    const tiempo = h("button", { class: "sec" + (finEnfoque ? " activo" : ""), type: "button", id: "btn-reloj",
      title: finEnfoque ? "Detener el temporizador" : "Enfocarme " + MIN_ENFOQUE + " minutos en esta tarea",
      onclick: () => { finEnfoque ? detenerReloj() : iniciarReloj(); pintar(); } }, textoReloj());
    const hecha = h("button", { class: "hecha", type: "button", disabled: guardando,
      onclick: async () => {
        guardando = true; error = ""; pintar();
        const ok = await marcarHecha(it);
        guardando = false;
        if (ok) detenerReloj(); else error = "No se pudo guardar. Revisa tu conexión.";
        pintar(); // los datos nuevos llegan solos desde Firebase y vuelven a pintar
      } }, guardando ? "Guardando…" : "✓ Hecha");
    const sig = items.length > 1 ? h("button", { class: "sec", type: "button", title: "Pasar a la siguiente (no cambia nada en la app)",
      onclick: () => { const i = saltadas.indexOf(it.key); if (i >= 0) saltadas.splice(i, 1); saltadas.push(it.key); detenerReloj(); pintar(); } }, "Siguiente ›") : null;
    b.appendChild(h("div", { class: "acc" }, hecha, sig, tiempo));
    if (error) b.appendChild(h("div", { class: "err", role: "alert" }, error));

    const despues = items.slice(1, 4);
    if (despues.length) b.appendChild(h("div", { class: "desp" }, "Después:",
      h("ol", null, despues.map(y => h("li", { title: tituloDe(y.it) }, tituloDe(y.it) + (y.atrasada ? " (atrasada)" : ""))))));
  }

  /* ---------- temporizador de enfoque ---------- */
  function textoReloj() {
    if (!finEnfoque) return "⏱ " + MIN_ENFOQUE + " min";
    const s = Math.max(0, Math.round((finEnfoque - Date.now()) / 1000));
    return "⏱ " + Math.floor(s / 60) + ":" + pad(s % 60);
  }
  function iniciarReloj() {
    finEnfoque = Date.now() + MIN_ENFOQUE * 60000;
    if (pip) pip.document.body.classList.remove("tiempo");
  }
  function detenerReloj() { finEnfoque = 0; }
  function cadaSegundo() {
    if (!pip) return;
    // cada minuto se vuelve a pintar (por si cambió el día a medianoche)
    if (++segundos % 60 === 0 && !guardando) pintar();
    if (finEnfoque && Date.now() >= finEnfoque) {
      detenerReloj(); pintar();
      pip.document.body.classList.add("tiempo");
      try { // un pitido corto al terminar
        const ctx = new (pip.AudioContext || pip.webkitAudioContext)();
        const o = ctx.createOscillator(); o.frequency.value = 880; o.connect(ctx.destination);
        o.start(); o.stop(ctx.currentTime + 0.4);
      } catch (_) {}
      return;
    }
    const btn = pip.document.getElementById("btn-reloj");
    if (btn && finEnfoque) btn.textContent = textoReloj();
  }

  /* ---------- abrir y cerrar ---------- */
  async function abrir() {
    if (!soportada || pip) return;
    // Debe llamarse desde un clic (el navegador lo exige).
    pip = await window.documentPictureInPicture.requestWindow({ width: 340, height: 250 });
    const D = pip.document;
    D.title = "Enfócate · Tareas";
    const fuente = D.createElement("link");
    fuente.rel = "stylesheet";
    fuente.href = "https://fonts.googleapis.com/css2?family=Outfit:wght@400;600;700&display=swap";
    D.head.appendChild(fuente);
    const st = D.createElement("style"); st.textContent = CSS; D.head.appendChild(st);
    pip.addEventListener("pagehide", () => {
      pip = null; clearInterval(reloj); reloj = null;
      if (alCambiar) alCambiar();
    });
    reloj = setInterval(() => { cadaSegundo(); }, 1000);
    pintar();
    if (alCambiar) alCambiar();
  }
  function cerrar() { if (pip) pip.close(); }

  return {
    soportada,
    abierta: () => !!pip,
    alternar: async () => (pip ? cerrar() : abrir()),
    cerrar,
    /** index.html lo llama cada vez que cambian los datos (en render). */
    refrescar: () => { if (pip && !guardando) pintar(); }
  };
}
