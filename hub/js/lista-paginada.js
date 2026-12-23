// =========================================================
// lista-paginada.js
// Lista de historial que lee solo lo que se ve. La usan Inspecciones
// (SIG-FO-115) y Liberación de contenedores; el SIG-FO-101 tiene la suya
// (usa otro SDK) con el mismo diseño (.hist en css/estilos.css).
//
//  - Escritorio: tabla con las filas que caben en la pantalla, y páginas.
//  - Celular: renglones con "Cargar más".
//  - Cada página se pide a Firestore una sola vez, a partir de la anterior.
//  - Los conteos los da el servidor, sin descargar documentos.
// =========================================================

import { mostrarToast, escaparHtml } from "./utils.js";

const ALTO_FILA = 42; // px, igual que .hist__tabla td en estilos.css
const FILAS_MINIMAS = 4;
const TANDA_MOVIL = 10;

/** ¿El error es por un índice compuesto que falta en Firestore? */
export const faltaIndice = (error) => error?.code === "failed-precondition";

/**
 * @param {Object} o
 * @param {HTMLElement} o.raiz  el .hist; sus piezas se marcan con data-h
 * @param {(cantidad:number, cursor:any) => Promise<{registros:Array, cursor:any, hayMas:boolean}>} o.traer
 * @param {() => Promise<{total:number|null, segmentos?:Object}|null>} [o.contar]
 * @param {(total:number|null, conteos:Object|null) => string} o.titulo
 * @param {() => string} o.vacio
 * @param {() => boolean} o.hayFiltros  (sin contar el segmento)
 * @param {(r) => string} o.filaTabla  celdas <td> (la última es el botón)
 * @param {(r) => string} o.filaMovil
 * @param {(r) => string} [o.claseFila]
 * @param {(r) => void} o.abrir
 * @param {(r, accion:string) => void} [o.accion]  botones con data-accion
 */
export function crearLista(o) {
  const el = (nombre) => o.raiz.querySelector(`[data-h="${nombre}"]`);
  const titulo = el("titulo"), limpiar = el("limpiar"), segmentos = el("segmentos");
  const movil = el("movil"), mas = el("mas"), cuerpo = el("cuerpo");
  const paginas = el("paginas"), rango = el("rango"), anterior = el("anterior"), siguiente = el("siguiente");
  const columnas = o.raiz.querySelectorAll("thead th").length;

  const estado = {
    registros: [], cursor: null, hayMas: false, conteos: null, segmento: "",
    pagina: 0, cargando: false, iniciada: false,
  };
  let consultaActual = 0;
  let espera = null;
  let filasAntes = 0;

  const esEscritorio = () => window.matchMedia("(min-width: 900px)").matches;
  const visible = () => o.raiz.offsetParent !== null;

  function filasQueCaben() {
    const inicio = cuerpo.getBoundingClientRect().top + window.scrollY;
    const barraInferior = document.querySelector(".nav-inferior")?.offsetHeight || 0;
    const pie = 86; // botones de página + márgenes de la tarjeta y la página
    return Math.max(FILAS_MINIMAS, Math.floor((window.innerHeight - barraInferior - pie - inicio) / ALTO_FILA));
  }

  function total() {
    if (!estado.hayMas && !estado.cargando) return estado.registros.length;
    if (!estado.conteos) return null;
    return (estado.segmento ? estado.conteos.segmentos?.[estado.segmento] : estado.conteos.total) ?? null;
  }

  function pintarResumen() {
    titulo.innerHTML = o.titulo(total(), estado.conteos);
    limpiar.classList.toggle("oculto", !estado.segmento && !o.hayFiltros());
    segmentos?.querySelectorAll("[data-segmento]").forEach((boton) => {
      const clave = boton.dataset.segmento;
      boton.setAttribute("aria-pressed", String(clave === estado.segmento));
      const cifra = boton.querySelector("b");
      if (cifra) cifra.textContent = estado.conteos?.segmentos?.[clave] ?? "";
    });
  }

  function mensaje(texto) {
    movil.innerHTML = `<p class="hist__vacio">${escaparHtml(texto)}</p>`;
    cuerpo.innerHTML = `<tr><td colspan="${columnas}" class="hist__vacio">${escaparHtml(texto)}</td></tr>`;
    mas.classList.add("oculto");
    paginas.classList.add("oculto");
  }

  function render() {
    pintarResumen();
    const { registros } = estado;
    if (!registros.length) return mensaje(o.vacio());

    const cuantos = total();
    const quedan = estado.hayMas && (cuantos === null || registros.length < cuantos);
    movil.innerHTML = registros.map((r, i) => `<div class="hist__fila" data-i="${i}" role="button" tabindex="0">${o.filaMovil(r)}</div>`).join("");
    mas.classList.toggle("oculto", !quedan);

    const porPagina = filasQueCaben();
    filasAntes = porPagina;
    estado.pagina = Math.min(Math.max(estado.pagina, 0), Math.ceil(registros.length / porPagina) - 1);
    const desde = estado.pagina * porPagina;
    const hasta = Math.min(desde + porPagina, registros.length);
    cuerpo.innerHTML = registros.slice(desde, hasta)
      .map((r, i) => `<tr data-i="${desde + i}" class="${o.claseFila?.(r) || ""}">${o.filaTabla(r)}</tr>`).join("");
    const haySiguiente = hasta < registros.length || quedan;
    paginas.classList.toggle("oculto", estado.pagina === 0 && !haySiguiente);
    rango.textContent = `${desde + 1}–${hasta}${cuantos === null ? "" : ` de ${cuantos}`}`;
    anterior.disabled = estado.pagina === 0;
    siguiente.disabled = !haySiguiente;
  }

  async function traerMas(cantidad) {
    const consulta = consultaActual;
    const r = await o.traer(cantidad, estado.cursor);
    if (consulta !== consultaActual) return;
    estado.registros.push(...r.registros);
    estado.cursor = r.cursor;
    estado.hayMas = r.hayMas;
  }

  async function contar() {
    if (!o.contar) return;
    const consulta = consultaActual;
    let conteos = null;
    try { conteos = await o.contar(); } catch (error) { console.warn("No se pudo contar en el servidor:", error); }
    if (consulta !== consultaActual) return;
    estado.conteos = conteos;
    if (!estado.cargando && visible()) render(); else pintarResumen();
  }

  /** Empieza de cero con los filtros de la pantalla. */
  async function consultar({ conservarConteos = false } = {}) {
    clearTimeout(espera);
    const consulta = ++consultaActual; // lo que responda una consulta anterior se descarta
    Object.assign(estado, { registros: [], cursor: null, hayMas: true, pagina: 0, cargando: true, iniciada: true });
    if (!conservarConteos) estado.conteos = null;
    pintarResumen();
    mensaje("Cargando…");
    if (!conservarConteos) contar();
    try {
      await traerMas(esEscritorio() ? filasQueCaben() : TANDA_MOVIL);
    } catch (error) {
      if (consulta !== consultaActual) return;
      console.error("Error al cargar el historial:", error);
      mostrarToast(`No se pudo cargar el historial. ${error.message || ""}`, "error");
      estado.hayMas = false;
    }
    if (consulta !== consultaActual) return;
    estado.cargando = false;
    render();
  }

  /** Junta cambios seguidos de los filtros (flechas de una fecha, por ejemplo). */
  function consultarPronto() {
    clearTimeout(espera);
    espera = setTimeout(consultar, 350);
  }

  async function conBotonOcupado(boton, tarea) {
    const consulta = consultaActual;
    boton.disabled = true;
    try {
      await tarea();
    } catch (error) {
      console.error("Error al cargar más registros:", error);
      mostrarToast(`No se pudieron cargar más registros. ${error.message || ""}`, "error");
    } finally {
      boton.disabled = false;
      if (consulta === consultaActual) render();
    }
  }

  /** Vuelve a mostrar la lista, completando la página si le faltan filas. */
  async function mostrar() {
    if (!estado.iniciada) return consultar();
    if (estado.cargando) return;
    const faltan = (estado.pagina + 1) * filasQueCaben() - estado.registros.length;
    if (esEscritorio() && faltan > 0 && estado.hayMas) {
      try { await traerMas(faltan); } catch (error) { console.warn("No se pudo completar la página:", error); }
    }
    render();
  }

  mas.addEventListener("click", () => conBotonOcupado(mas, () => traerMas(TANDA_MOVIL)));
  anterior.addEventListener("click", () => { estado.pagina -= 1; render(); });
  siguiente.addEventListener("click", () => conBotonOcupado(siguiente, async () => {
    const porPagina = filasQueCaben();
    const hasta = (estado.pagina + 2) * porPagina;
    if (estado.registros.length < hasta && estado.hayMas) await traerMas(hasta - estado.registros.length);
    if (estado.registros.length > (estado.pagina + 1) * porPagina) estado.pagina += 1;
  }));

  segmentos?.addEventListener("click", (evento) => {
    const boton = evento.target.closest("[data-segmento]");
    if (!boton || boton.dataset.segmento === estado.segmento) return;
    estado.segmento = boton.dataset.segmento;
    consultar({ conservarConteos: true });
  });

  function alPulsar(evento) {
    const fila = evento.target.closest("[data-i]");
    if (!fila) return;
    const registro = estado.registros[Number(fila.dataset.i)];
    const accion = evento.target.closest("[data-accion]")?.dataset.accion;
    if (accion && accion !== "ver") o.accion?.(registro, accion);
    else o.abrir(registro);
  }
  cuerpo.addEventListener("click", alPulsar);
  movil.addEventListener("click", alPulsar);
  movil.addEventListener("keydown", (evento) => {
    if ((evento.key === "Enter" || evento.key === " ") && evento.target.matches(".hist__fila")) {
      evento.preventDefault();
      alPulsar(evento);
    }
  });

  let esperaTamano = null;
  window.addEventListener("resize", () => {
    clearTimeout(esperaTamano);
    esperaTamano = setTimeout(() => {
      if (!estado.iniciada || estado.cargando || !visible()) return;
      // Se mantiene a la vista el primer registro de la página actual.
      if (filasAntes) estado.pagina = Math.floor((estado.pagina * filasAntes) / filasQueCaben());
      mostrar();
    }, 150);
  });

  return {
    consultar, consultarPronto, mostrar,
    get registros() { return estado.registros; },
    get segmento() { return estado.segmento; },
    set segmento(clave) { estado.segmento = clave; },
    ocultarSegmentos: (si) => segmentos?.classList.toggle("oculto", si),
    buscar: (id) => estado.registros.find((r) => r.id === id) || null,
    /** Saca un registro eliminado y vuelve a contar. */
    quitar(id) {
      estado.registros = estado.registros.filter((r) => r.id !== id);
      estado.conteos = null;
      contar();
    },
  };
}

/**
 * Buscador con sugerencias: escribir no consulta el historial; al elegir una
 * opción se hace una sola consulta exacta.
 * @param {Object} o
 * @param {HTMLInputElement} o.campo
 * @param {HTMLElement} o.lista   <ul role="listbox">
 * @param {(texto:string) => Array<{etiqueta:string, texto:string}>} o.opciones
 * @param {() => Promise} [o.preparar]  carga las listas pequeñas (una vez)
 * @param {(opcion:Object|null) => void} o.alElegir  null = se borró la búsqueda
 */
export function crearBuscador(o) {
  let opciones = [], activa = 0, elegida = null, preparado = null;

  function pintar() {
    const texto = o.campo.value.trim();
    const abierta = texto.length >= 2 && document.activeElement === o.campo && texto !== elegida?.texto;
    opciones = abierta ? o.opciones(texto) : [];
    activa = Math.min(activa, Math.max(0, opciones.length - 1));
    o.lista.classList.toggle("oculto", !abierta);
    o.campo.setAttribute("aria-expanded", String(abierta));
    if (opciones.length) o.campo.setAttribute("aria-activedescendant", `${o.lista.id}-${activa}`);
    else o.campo.removeAttribute("aria-activedescendant");
    o.lista.innerHTML = opciones.map((op, i) => `
      <li id="${o.lista.id}-${i}" role="option" data-i="${i}" aria-selected="${i === activa}">
        <small>${escaparHtml(op.etiqueta)}</small>${escaparHtml(op.texto)}
      </li>`).join("") || '<li class="hist__sin-opciones">Sin coincidencias</li>';
  }

  function elegir(i) {
    if (!opciones[i]) return;
    elegida = opciones[i];
    o.campo.value = elegida.texto;
    pintar();
    o.alElegir(elegida);
  }

  o.campo.addEventListener("input", () => {
    activa = 0;
    if (!o.campo.value.trim() && elegida) {
      elegida = null;
      o.alElegir(null);
    }
    if (o.preparar && o.campo.value.trim().length >= 2) {
      preparado = preparado || o.preparar().catch((e) => console.warn("No se pudieron cargar las sugerencias:", e));
      preparado.then(pintar);
    }
    pintar();
  });
  o.campo.addEventListener("focus", pintar);
  o.campo.addEventListener("blur", pintar);
  o.campo.addEventListener("keydown", (evento) => {
    if (evento.key === "Enter") {
      evento.preventDefault();
      elegir(activa);
    } else if (opciones.length && (evento.key === "ArrowDown" || evento.key === "ArrowUp")) {
      evento.preventDefault();
      activa = (activa + (evento.key === "ArrowDown" ? 1 : -1) + opciones.length) % opciones.length;
      pintar();
    } else if (evento.key === "Escape" && !o.lista.classList.contains("oculto")) {
      evento.preventDefault();
      opciones = [];
      o.lista.classList.add("oculto");
      o.campo.setAttribute("aria-expanded", "false");
    }
  });
  // mousedown: se elige antes de que el campo pierda el foco y la lista se cierre.
  o.lista.addEventListener("mousedown", (evento) => {
    evento.preventDefault();
    const li = evento.target.closest("[data-i]");
    if (li) elegir(Number(li.dataset.i));
  });

  return { limpiar() { elegida = null; o.campo.value = ""; pintar(); } };
}

export const sinTildes = (t) => String(t || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

/** "Mié 23/12" a partir de "2026-12-23". */
export function fechaLista(iso) {
  const [a, m, d] = String(iso || "").split("-").map(Number);
  if (!a || !m || !d) return "—";
  const dia = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"][new Date(a, m - 1, d).getDay()];
  return `${dia} ${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}`;
}

/**
 * Lista y detalle en la misma página, según la dirección (?ver=<id>): así
 * recargar, el botón Atrás y un enlace compartido abren lo que corresponde.
 */
export function crearNavegacion({ pagina, mostrarLista, mostrarDetalle }) {
  const idEnUrl = () => new URLSearchParams(location.search).get("ver");
  const segunUrl = () => (idEnUrl() ? mostrarDetalle(idEnUrl()) : mostrarLista());
  const ir = (url) => { history.pushState(null, "", url); window.scrollTo(0, 0); segunUrl(); };
  window.addEventListener("popstate", segunUrl);
  return {
    idEnUrl, segunUrl,
    abrir: (id) => ir(`${pagina}?ver=${encodeURIComponent(id)}`),
    volver: () => ir(pagina),
  };
}
