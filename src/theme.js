import { remember } from './storage.js';

// Se lee de la página, que el guion de la cabecera ya pintó: otra pestaña puede haber guardado
// uno distinto. Sin elección es el oscuro.
export function currentTheme() {
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

// La barra del navegador en un teléfono toma el color del fondo.
export function paintBrowserBar() {
  const ground = getComputedStyle(document.documentElement).getPropertyValue('--ground').trim();
  document.querySelector('meta[name="theme-color"]').content = ground;
}

export function toggleTheme() {
  const next = currentTheme() === 'light' ? 'dark' : 'light';
  document.documentElement.dataset.theme = next;
  remember('trenza.theme', next);
  paintBrowserBar();
}
