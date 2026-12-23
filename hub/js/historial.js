// =========================================================
// historial.js
// Controlador de inspecciones.html: filtros, listado y detalle de cada
// recorrido. La lista lee solo la página visible (lista-paginada.js) y los
// totales los da el servidor (consultas-historial.js).
// El inspector solo ve sus propios recorridos (reforzado por
// firestore.rules); el admin ve todos y además filtra por inspector.
//
// Un recorrido es UN SOLO documento que cubre todas las áreas de un
// turno (ver idRecorrido() en firestore.js) — no hay un documento por
// área, así que cada fila de la lista y cada vista de detalle
// representan el reporte completo, no un proceso aislado.
// =========================================================

import { protegerPagina, cerrarSesion, esRolDeGestion, etiquetaRol } from "./auth.js";
import {
  eliminarInspeccion,
  obtenerInspeccion,
  obtenerChecklist,
  obtenerVersionChecklist,
  listarUsuarios,
} from "./firestore.js";
import { CHECKLIST_ID } from "./firebase-config.js";
import {
  formatearFechaHora,
  formatearFechaISOCorta,
  clasificarCumplimiento,
  iniciales,
  ICONOS,
  mostrarErrorEn,
  mostrarCarga,
  mostrarToast,
  escaparHtml,
} from "./utils.js";
import { crearLista, crearBuscador, crearNavegacion, sinTildes, fechaLista } from "./lista-paginada.js";
import { inspecciones, resumenInspecciones, UMBRAL_BAJO } from "./consultas-historial.js";

const textoUsuario = document.getElementById("texto-usuario");
const avatarUsuario = document.getElementById("avatar-usuario");
const btnSalir = document.getElementById("btn-salir");

const vistaLista = document.getElementById("vista-lista");
const vistaDetalle = document.getElementById("vista-detalle");
const detalleContenido = document.getElementById("detalle-contenido");
const btnVolver = document.getElementById("btn-volver");
const btnEliminarDetalle = document.getElementById("btn-eliminar-detalle");

const filtroMes = document.getElementById("filtro-mes");
const filtroArea = document.getElementById("filtro-area");
const filtroTurno = document.getElementById("filtro-turno");
const campoInspector = document.getElementById("campo-inspector");
const btnLimpiarFiltros = document.getElementById("btn-limpiar-filtros");

/* Cada respuesta se muestra con icono + etiqueta, nunca solo con color. */
const PRESENTACION_RESPUESTA = {
  cumple: { clase: "badge-exito", icono: ICONOS.check, etiqueta: "Cumple" },
  no_cumple: { clase: "badge-error", icono: ICONOS.cruz, etiqueta: "No cumple" },
  na: { clase: "badge-neutro", icono: ICONOS.menos, etiqueta: "No aplica" },
};

function mesActualISO() {
  const hoy = new Date();
  return `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, "0")}`;
}

const estado = {
  usuario: null,
  perfil: null,
  esGestor: false, // admin o coordinador: ve todos los recorridos
  inspector: null, // {uid, texto} elegido en el buscador
};

/* ---------------------------------------------------------
   Arranque
   --------------------------------------------------------- */

protegerPagina({}, async ({ user, perfil }) => {
  estado.usuario = user;
  estado.perfil = perfil;
  estado.esGestor = esRolDeGestion(perfil.rol);

  const nombreVisible = perfil.nombre || user.email;
  textoUsuario.textContent = `${nombreVisible} · ${etiquetaRol(perfil.rol)}`;
  avatarUsuario.textContent = iniciales(nombreVisible);

  if (!estado.esGestor) {
    // Se ocultan todos los enlaces al panel (barra inferior y cabecera).
    document
      .querySelectorAll('a[href="admin.html"]')
      .forEach((enlace) => enlace.classList.add("oculto"));
  }
  // El inspector solo ve lo suyo: buscar por inspector no le sirve.
  campoInspector.classList.toggle("oculto", !estado.esGestor);

  filtroMes.value = mesActualISO();
  poblarAreas();
  await navegacion.segunUrl();
});

btnSalir.addEventListener("click", () => cerrarSesion());
btnVolver.addEventListener("click", () => navegacion.volver());

/* ---------------------------------------------------------
   Filtros: se aplican al cambiarlos
   --------------------------------------------------------- */

[filtroMes, filtroArea, filtroTurno].forEach((campo) =>
  campo.addEventListener("change", () => lista.consultarPronto())
);

btnLimpiarFiltros.addEventListener("click", () => {
  filtroMes.value = mesActualISO();
  filtroArea.value = "";
  filtroTurno.value = "";
  estado.inspector = null;
  buscador.limpiar();
  lista.segmento = "";
  lista.consultar();
});

async function poblarAreas() {
  try {
    const checklist = await obtenerChecklist(CHECKLIST_ID);
    const areas = (checklist?.areas || []).sort((a, b) => (a.orden ?? 0) - (b.orden ?? 0));
    for (const area of areas) {
      const opcion = document.createElement("option");
      opcion.value = area.id;
      opcion.textContent = area.nombre;
      filtroArea.appendChild(opcion);
    }
  } catch (error) {
    console.error("No se pudieron cargar las áreas:", error);
  }
}

// Los usuarios se leen la primera vez que se busca, no al abrir. Van TODOS,
// no solo los de rol "inspector": los gestores también inspeccionan.
let usuarios = [];
const buscador = crearBuscador({
  campo: document.getElementById("filtro-busqueda"),
  lista: document.getElementById("sugerencias"),
  preparar: async () => { usuarios = await listarUsuarios(); },
  opciones: (texto) => usuarios
    .map((u) => ({ uid: u.uid, texto: u.nombre || u.email || u.uid, etiqueta: etiquetaRol(u.rol) }))
    .filter((u) => sinTildes(u.texto).includes(sinTildes(texto)))
    .sort((a, b) => a.texto.localeCompare(b.texto))
    .slice(0, 6),
  alElegir(opcion) {
    estado.inspector = opcion;
    lista.consultar();
  },
});

function leerFiltros() {
  const mesISO = filtroMes.value || mesActualISO();
  const [anio, mes] = mesISO.split("-").map(Number);
  // Un inspector siempre queda restringido a sus propios recorridos
  // (reforzado además por las reglas de Firestore).
  const soloDe = estado.esGestor ? "" : estado.usuario.uid;
  return {
    soloDe,
    inspectorUid: soloDe || estado.inspector?.uid || "",
    turno: filtroTurno.value,
    area: filtroArea.value,
    desde: new Date(anio, mes - 1, 1),
    hasta: new Date(anio, mes, 0, 23, 59, 59, 999),
    bajas: lista.segmento === "bajas",
  };
}

const nombreMes = () =>
  new Date(`${filtroMes.value || mesActualISO()}-15T12:00:00`).toLocaleDateString("es-GT", { month: "long", year: "numeric" });

/* ---------------------------------------------------------
   Lista: cada fila es UN recorrido completo (todas sus áreas), sea
   borrador o ya enviado; el borrador se distingue con una insignia.
   --------------------------------------------------------- */

const esBorrador = (insp) => insp.estado === "borrador";
const procesos = (insp) => Object.keys(insp.areas || {}).sort();

function selloCumplimiento(insp) {
  if (esBorrador(insp)) return '<span class="hist__sello hist__sello--pendiente">Por terminar</span>';
  const porcentaje = insp.resultado?.porcentajeCumplimiento ?? 0;
  const { etiqueta, icono, estado: nivel } = clasificarCumplimiento(porcentaje);
  const clase = nivel === "critico" ? "hist__sello--no" : nivel === "alerta" ? "hist__sello--alerta" : "";
  return `<span class="hist__sello ${clase}" title="${etiqueta}">${icono}${porcentaje}%</span>`;
}

// Un borrador se descarta desde la lista (no tiene detalle): su autor o un
// gestor. Lo ya enviado lo elimina un gestor desde el detalle.
const botonDescartar = (insp) =>
  esBorrador(insp) && (estado.esGestor || insp.inspectorUid === estado.usuario.uid)
    ? '<button type="button" class="hist__quitar" data-accion="eliminar">Eliminar</button>' : "";

const lista = crearLista({
  raiz: document.querySelector(".hist"),
  traer: (cantidad, cursor) => inspecciones.pagina(leerFiltros(), cantidad, cursor),
  // Por proceso no hay conteo posible en el servidor (ver consultas-historial.js).
  contar: () => (filtroArea.value ? null : resumenInspecciones(leerFiltros())),
  hayFiltros: () => Boolean(filtroArea.value || filtroTurno.value || estado.inspector || filtroMes.value !== mesActualISO()),
  titulo(total, conteos) {
    const cifra = total === null ? "Inspecciones" : `${total} ${total === 1 ? "inspección" : "inspecciones"}`;
    const promedio = conteos?.promedio === null || conteos?.promedio === undefined ? ""
      : ` <span class="hist__dato">· ${Math.round(conteos.promedio * 10) / 10}% de cumplimiento promedio</span>`;
    return `${cifra} en ${escaparHtml(nombreMes())}${lista.segmento ? "" : promedio}`;
  },
  vacio: () => (lista.segmento ? `Ninguna inspección quedó bajo ${UMBRAL_BAJO}% con estos filtros.` : "No hay inspecciones con estos filtros."),
  claseFila: (insp) => (!esBorrador(insp) && (insp.resultado?.porcentajeCumplimiento ?? 0) < UMBRAL_BAJO ? "hist__tr--no" : ""),
  filaTabla: (insp) => `
    <td>${fechaLista(insp.fechaInspeccion)}</td>
    <td>${escaparHtml(String(insp.turno ?? "—"))}</td>
    <td>${escaparHtml(insp.inspectorNombre || "—")}</td>
    <td title="${escaparHtml(procesos(insp).join(", "))}"><strong>${procesos(insp).length}</strong> · ${escaparHtml(procesos(insp).join(", ") || "—")}</td>
    <td>${selloCumplimiento(insp)}</td>
    <td>${botonDescartar(insp)}<button type="button" class="hist__ver" data-accion="ver" aria-label="${esBorrador(insp) ? "Continuar" : "Ver"} recorrido del ${fechaLista(insp.fechaInspeccion)}, turno ${escaparHtml(String(insp.turno ?? ""))}">›</button></td>`,
  filaMovil: (insp) => `
    <span class="hist__fila-texto">
      <span class="hist__fila-titulo"><strong>${fechaLista(insp.fechaInspeccion)}</strong> · Turno ${escaparHtml(String(insp.turno ?? "—"))}</span>
      <span class="hist__fila-cliente">${escaparHtml(insp.inspectorNombre || "—")}</span>
      <span class="hist__fila-meta">${procesos(insp).length} procesos: ${escaparHtml(procesos(insp).join(", ") || "—")}</span>
    </span>${botonDescartar(insp)}${selloCumplimiento(insp)}`,
  abrir: (insp) => (esBorrador(insp) ? continuarBorrador(insp) : navegacion.abrir(insp.id)),
  accion: (insp) => borrarInspeccion(insp),
});

function continuarBorrador(insp) {
  const datos = { fecha: insp.fechaInspeccion || "", turno: String(insp.turno ?? "") };
  // Respaldo por si el servidor local reescribe la URL (quita ".html") y en
  // esa redirección se pierde el query string: index.html lo usa si llega
  // sin parámetros.
  try {
    localStorage.setItem("sigfo115_continuar_recorrido", JSON.stringify(datos));
  } catch {
    /* localStorage no disponible: la URL normal debería bastar */
  }
  location.href = `/hub/sig-fo-115/index.html?${new URLSearchParams(datos)}`;
}

const navegacion = crearNavegacion({
  pagina: "inspecciones.html",
  mostrarDetalle,
  mostrarLista() {
    vistaDetalle.classList.add("oculto");
    vistaLista.classList.remove("oculto");
    return lista.mostrar();
  },
});

/** @returns {Promise<boolean>} true si se eliminó, false si se canceló o falló. */
async function borrarInspeccion(insp) {
  const etiquetaRecorrido = `turno ${insp.turno} del ${formatearFechaISOCorta(insp.fechaInspeccion)}`;
  const advertencia = esBorrador(insp)
    ? `¿Eliminar el borrador del recorrido de ${etiquetaRecorrido}? Se perderá todo el avance guardado.`
    : `¿Eliminar el recorrido ya enviado de ${etiquetaRecorrido}? Esto borra el registro definitivo y no se puede deshacer.`;
  if (!confirm(advertencia)) return false;

  try {
    await eliminarInspeccion(insp.id);
    mostrarToast(esBorrador(insp) ? "Borrador eliminado." : "Recorrido eliminado.", "exito");
    inspecciones.olvidar();
    lista.quitar(insp.id);
    if (!navegacion.idEnUrl()) lista.mostrar();
    return true;
  } catch (error) {
    console.error("No se pudo eliminar el recorrido:", error);
    mostrarToast("No se pudo eliminar.", "error");
    return false;
  }
}

/* ---------------------------------------------------------
   Detalle de un recorrido (todas sus áreas)
   --------------------------------------------------------- */

async function mostrarDetalle(id) {
  vistaLista.classList.add("oculto");
  vistaDetalle.classList.remove("oculto");
  btnEliminarDetalle.classList.add("oculto");
  mostrarCarga(detalleContenido, "Cargando inspección…");

  try {
    // Si se abrió desde la lista, ya está leído.
    const recorrido = lista.buscar(id) || await obtenerInspeccion(id);
    if (navegacion.idEnUrl() !== id) return;
    if (!recorrido) {
      mostrarErrorEn(detalleContenido, "La inspección no existe o fue eliminada.");
      return;
    }

    const version = await obtenerVersionChecklist(
      recorrido.checklistId || CHECKLIST_ID,
      recorrido.version
    );

    if (navegacion.idEnUrl() !== id) return;
    renderDetalle(recorrido, version);

    // Solo un gestor puede eliminar desde el detalle (cualquier recorrido);
    // el propio inspector borra sus borradores desde la lista, no aquí.
    if (estado.esGestor) {
      btnEliminarDetalle.classList.remove("oculto");
      btnEliminarDetalle.onclick = async () => {
        const eliminado = await borrarInspeccion(recorrido);
        if (eliminado) navegacion.volver();
      };
    }
  } catch (error) {
    console.error("Error al cargar el detalle del recorrido:", error);
    mostrarErrorEn(detalleContenido, "No se pudo cargar el detalle de la inspección.");
  }
}

function renderDetalle(insp, version) {
  const r = insp.resultado || {};
  const porcentaje = r.porcentajeCumplimiento ?? 0;
  const { etiqueta, icono, estado: nivel } = clasificarCumplimiento(porcentaje);
  const colorInk = `var(--estado-${nivel}-ink)`;
  const pendiente = esBorrador(insp);

  // Cifra protagonista: el cumplimiento GLOBAL del recorrido completo,
  // no de un solo proceso.
  let html = `
    <section class="tarjeta">
      <div class="texto-centro" style="padding: var(--e3) 0 var(--e4);">
        <div class="cifra-hero" style="color:${colorInk};">${porcentaje}%</div>
        <span class="badge badge-${
          pendiente ? "exito" : nivel === "bien" ? "exito" : nivel === "alerta" ? "alerta" : "error"
        }" style="margin-top: var(--e2);">
          ${pendiente ? "" : icono}${escaparHtml(pendiente ? "Pendiente de terminar" : etiqueta)}
        </span>
        <p class="texto-suave texto-xs" style="margin-top: var(--e2);">
          Cumplimiento ponderado del recorrido completo
        </p>
      </div>

      <hr class="separador" />

      <p class="texto-suave texto-sm mb-0">
        Turno ${escaparHtml(String(insp.turno ?? "—"))} ·
        ${escaparHtml(formatearFechaISOCorta(insp.fechaInspeccion))}
        ${insp.enviadaEn ? ` · Enviado ${escaparHtml(formatearFechaHora(insp.enviadaEn))}` : ""}
      </p>
      <p class="texto-suave texto-sm mb-0">
        Inspector: ${escaparHtml(insp.inspectorNombre || "—")} ·
        Versión del checklist ${escaparHtml(String(insp.version ?? "—"))}
      </p>
    </section>

    <div class="fichas">
      <div class="ficha">
        <div class="ficha__valor">${r.cumple ?? 0}</div>
        <div class="ficha__etiqueta">Cumple</div>
      </div>
      <div class="ficha">
        <div class="ficha__valor">${r.noCumple ?? 0}</div>
        <div class="ficha__etiqueta">No cumple</div>
      </div>
      <div class="ficha">
        <div class="ficha__valor">${r.na ?? 0}</div>
        <div class="ficha__etiqueta">No aplica</div>
      </div>
      <div class="ficha">
        <div class="ficha__valor">${r.totalEvaluados ?? 0}</div>
        <div class="ficha__etiqueta">Evaluados</div>
      </div>
    </div>
  `;

  const secciones = version?.secciones || [];
  const areasOrdenadas = Object.entries(insp.areas || {}).sort((a, b) => a[0].localeCompare(b[0]));

  for (const [areaId, datosArea] of areasOrdenadas) {
    const rArea = datosArea.resultado || {};
    const denomArea = (rArea.cumple ?? 0) + (rArea.noCumple ?? 0);
    const pctArea = denomArea > 0 ? rArea.porcentajeCumplimiento : null;

    html += `
      <section class="tarjeta">
        <div class="flex-entre mb-1">
          <h2 style="font-size: var(--txt-lg); margin:0;">
            ${escaparHtml(areaId)} · ${escaparHtml(datosArea.areaNombre || areaId)}
          </h2>
          <span class="texto-sm" style="font-weight:800;">${pctArea === null ? "—" : pctArea + "%"}</span>
        </div>
    `;

    if (datosArea.comentarios) {
      html += `<p class="texto-suave texto-sm">${escaparHtml(datosArea.comentarios)}</p>`;
    }

    if (datosArea.hisopado?.registros?.length) {
      html += `<h3 class="seccion-titulo"><span>Prueba de hisopado</span></h3>`;
      html += datosArea.hisopado.registros
        .map(
          (reg) => `
          <div class="separador"></div>
          <p class="texto-sm mb-0"><strong>Área/Máquina:</strong> ${escaparHtml(reg.areaMaquina)}</p>
          <p class="texto-sm mb-0"><strong>Superficie:</strong> ${escaparHtml(reg.superficie)}</p>
          <p class="texto-sm mb-0"><strong>Supervisor:</strong> ${escaparHtml(reg.supervisor)}</p>
          <p class="texto-sm mb-0"><strong>Límite:</strong> ${escaparHtml(reg.limite)}</p>
          <p class="texto-sm"><strong>Resultado:</strong> ${escaparHtml(reg.resultado)}</p>
        `
        )
        .join("");
    }

    for (const seccion of secciones) {
      const aspectosConRespuesta = seccion.aspectos.filter((a) => datosArea.respuestas?.[a.id]);
      if (aspectosConRespuesta.length === 0) continue;

      html += `<h3 class="seccion-titulo"><span>${escaparHtml(seccion.titulo)}</span></h3>`;

      for (const aspecto of aspectosConRespuesta) {
        const respuesta = datosArea.respuestas[aspecto.id];
        const vista =
          PRESENTACION_RESPUESTA[respuesta.valor] || {
            clase: "badge-neutro",
            icono: "",
            etiqueta: respuesta.valor,
          };
        const modificador =
          respuesta.valor === "no_cumple"
            ? "aspecto--incumple"
            : respuesta.valor === "na"
            ? "aspecto--na"
            : "aspecto--respondido";

        html += `
          <div class="aspecto ${modificador}">
            <p class="aspecto__texto" style="margin-bottom: var(--e2);">
              ${escaparHtml(aspecto.texto)}
            </p>
            <span class="badge ${vista.clase}">${vista.icono}${escaparHtml(vista.etiqueta)}</span>
            ${
              respuesta.observacion
                ? `<p class="texto-suave texto-sm" style="margin: var(--e2) 0 0;">${escaparHtml(
                    respuesta.observacion
                  )}</p>`
                : ""
            }
          </div>
        `;
      }
    }

    html += `</section>`;
  }

  detalleContenido.innerHTML = html;
}
