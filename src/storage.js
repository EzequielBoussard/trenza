// Con las cookies bloqueadas leer y guardar tiran una excepción: lo elegido dura lo que la pestaña.
export function recall(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function recallObject(key) {
  try {
    return JSON.parse(recall(key)) || {};
  } catch {
    return {};
  }
}

// Con null se borra.
export function remember(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Sin almacenamiento no hay nada que hacer.
  }
}
