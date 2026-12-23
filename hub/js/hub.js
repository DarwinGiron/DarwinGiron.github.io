// =========================================================
// hub.js
// Controlador de index.html (Hub Principal de Formatos)
// =========================================================

import { protegerPagina, cerrarSesion, esRolDeGestion, etiquetaRol } from "./auth.js";
import { iniciales } from "./utils.js";

const textoUsuario = document.getElementById("texto-usuario");
const avatarUsuario = document.getElementById("avatar-usuario");
const btnSalir = document.getElementById("btn-salir");
const linkAdminSuperior = document.getElementById("link-admin-superior");

const perfilMenu = document.getElementById("perfil-menu");
const perfilMenuPanel = document.getElementById("perfil-menu-panel");
const perfilMenuNombre = document.getElementById("perfil-menu-nombre");

const seccionGestion = document.getElementById("seccion-gestion");

protegerPagina({}, ({ user, perfil }) => {
  const nombreVisible = perfil.nombre || user.email;
  textoUsuario.textContent = `${nombreVisible} · ${etiquetaRol(perfil.rol)}`;
  avatarUsuario.textContent = iniciales(nombreVisible);
  perfilMenuNombre.textContent = `${nombreVisible} · ${etiquetaRol(perfil.rol)}`;

  if (!esRolDeGestion(perfil.rol) && linkAdminSuperior) {
    linkAdminSuperior.classList.add("oculto");
  }

  // Validación, indicadores y usuarios arrancan ocultos en el HTML y solo se
  // descubren para admin/coordinador: el inspector no valida nada, él
  // levanta reportes desde el botón dentro del checklist.
  seccionGestion.classList.toggle("oculto", !esRolDeGestion(perfil.rol));
});

btnSalir.addEventListener("click", () => cerrarSesion());

/* ---------------------------------------------------------
   Menú de perfil: el avatar es el disparador; Configuraciones y Salir
   viven adentro, en vez de sueltos en la cabecera.
   --------------------------------------------------------- */

function mostrarMenu(abierto) {
  perfilMenuPanel.classList.toggle("oculto", !abierto);
  avatarUsuario.setAttribute("aria-expanded", String(abierto));
}

avatarUsuario.addEventListener("click", () => mostrarMenu(perfilMenuPanel.classList.contains("oculto")));

document.addEventListener("click", (evento) => {
  if (!perfilMenu.contains(evento.target)) mostrarMenu(false);
});

document.addEventListener("keydown", (evento) => {
  if (evento.key !== "Escape" || perfilMenuPanel.classList.contains("oculto")) return;
  mostrarMenu(false);
  avatarUsuario.focus();
});
