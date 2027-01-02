// Fecha de hoy en Colombia ("2027-01-31"). toISOString() da la fecha UTC, que
// desde las 7 p. m. ya es la del día siguiente.
export function todayISO() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })
}

// new Date("2027-01-31") se interpreta en UTC y en Colombia se ve como el día
// anterior; una fecha sin hora se lee aquí como día local.
export function parseDate(value) {
  return new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00` : value)
}
