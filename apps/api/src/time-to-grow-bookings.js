const MAX_DATABASE_INTEGER = 2_147_483_647;
export const TIME_TO_GROW_MAX_GUESTS = 10_000;

const record = value => value && typeof value === "object" && !Array.isArray(value) ? value : {};
const text = (...values) => values.find(value =>
  typeof value === "string" && value.trim() && !value.includes("\0")
)?.trim() || null;

function number(...values) {
  for (const value of values) {
    if (typeof value !== "number" && !(typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value.trim()))) continue;
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return null;
}

function count(...values) {
  for (const value of values) {
    const parsed = number(value);
    if (Number.isSafeInteger(parsed)) return parsed;
  }
  return null;
}

function date(value) {
  if (typeof value !== "string" || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) return "";
  const parsed = new Date(value + "T00:00:00Z");
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : "";
}

function time(value) {
  if (typeof value !== "string") return "";
  if (/^24:00(?::00(?:\.0{1,6})?)?$/.test(value.trim())) return value.trim();
  const match = /^([01]?\d|2[0-3]):([0-5]\d)(:[0-5]\d(?:\.\d{1,6})?)?$/.exec(value.trim());
  return match ? `${match[1].padStart(2, "0")}:${match[2]}${match[3] || ""}` : "";
}

function dateTime(...values) {
  const value = text(...values);
  return /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?)(?:Z|[+-]\d{2}:?\d{2})?$/.exec(value || "");
}

function normalizeBooking(value, index) {
  const booking = record(value);
  const start = record(booking.start);
  const end = record(booking.end);
  const status = record(booking.status);
  const owner = record(booking.owner);
  const customer = record(booking.customer);
  const product = record(booking.product);
  const order = record(booking.order);
  const checkIn = record(booking.check_in_status);
  const starts = dateTime(booking.start_datetime, booking.start);
  const ends = dateTime(booking.end_datetime, booking.end);

  const rawId = text(booking.id, booking.booking_id);
  const externalId = /^[A-Za-z0-9_-]+$/.test(rawId || "") ? rawId : null;
  const bookingDate = date(start.date) || date(booking.date) || date(starts?.[1]);
  const startTime = time(start.time) || time(booking.start_time) || time(starts?.[2]);
  const endTime = time(end.time) || time(booking.end_time) || time(ends?.[2]);
  const statusId = text(status.id, booking.status);
  const statusName = text(status.name, status.id, booking.status);
  const ownerName = text(owner.name, customer.name, booking.customer_name);
  const productName = text(product.effective_name, product.name, booking.product_name, booking.product);
  const size = count(booking.size, booking.players_count, booking.number_of_players);
  const total = number(order.total_amount, order.total, booking.total_amount, booking.total);
  const totalAmount = total !== null && Number.isSafeInteger(Math.round(total * 100)) ? total : null;
  const paymentStatus = text(order.payment_status, booking.payment_status);
  const checkInTotal = count(checkIn.total);
  const checkedIn = count(checkIn.checked_in);
  const players = Array.isArray(booking.players) ? booking.players.flatMap((value, playerIndex) => {
    const player = record(value);
    const id = text(player.id);
    const firstName = text(player.first_name);
    const lastName = text(player.last_name);
    const email = text(player.email);
    if (!id && !firstName && !lastName && !email) return [];
    return [{
      id: id || `participant:${playerIndex}`,
      first_name: firstName || "",
      last_name: lastName || "",
      email,
      phone: text(player.phone),
      birthday: date(player.birthday) || null,
      accept_waiver: player.accept_waiver === true,
    }];
  }) : [];
  const canImport = Boolean(externalId && bookingDate && startTime && endTime && productName && paymentStatus &&
    size !== null && size <= TIME_TO_GROW_MAX_GUESTS &&
    totalAmount !== null && Math.round(totalAmount * 100) <= MAX_DATABASE_INTEGER);
  const canCheckIn = /^[a-z0-9]{26}$/.test(externalId || "") && Boolean(bookingDate && startTime && size > 0 && size <= TIME_TO_GROW_MAX_GUESTS);

  return {
    ...booking,
    id: externalId || `missing:${index}`,
    externalId,
    rowKey: `${externalId || "missing"}:${index}`,
    incomplete: !canImport || !statusId || !ownerName ||
      (booking.players != null && (!Array.isArray(booking.players) || players.length !== booking.players.length)),
    canImport,
    canCheckIn,
    productName,
    start: { date: bookingDate, time: startTime },
    end: { time: endTime },
    status: { id: statusId || "unknown", name: statusName || "—" },
    owner: { name: ownerName || "Бронь", phone: text(owner.phone, customer.phone), email: text(owner.email, customer.email) },
    product: { ...product, effective_name: productName || "Бронь" },
    size,
    order: { ...order, total_amount: totalAmount, payment_status: paymentStatus || "unknown", payment_status_display: text(order.payment_status_display, paymentStatus) || "—" },
    check_in_status: { total: checkInTotal, checked_in: checkedIn },
    players,
  };
}

export function normalizeTimeToGrowBookings(payload) {
  if (!Array.isArray(payload?.data)) {
    throw Object.assign(new Error("Time to Grow did not return a booking list"), {
      code: "TIME_TO_GROW_INVALID_RESPONSE",
    });
  }
  return payload.data.map(normalizeBooking);
}

// Visits and bookings have different IDs. Only borrow the zone for complete,
// unambiguous groups. Never transfer customer, payment or check-in data.
export function calendarZones(visits, details, classify) {
  function group(rows) {
    const groups = new Map();
    for (const row of rows) {
      if (!row.start.date || !row.start.time || !row.size) continue;
      const key = [row.start.date, row.start.time, row.size].join("|");
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    return groups;
  }
  const zones = new Map();
  const bySlot = group(details);
  for (const [slot, rows] of group(visits)) {
    const matches = bySlot.get(slot);
    if (matches?.length !== rows.length) continue;
    const types = new Set(matches.map(row => row.productName && classify(row.productName).zoneName));
    if (types.size !== 1) continue;
    const [zone] = types;
    if (zone) for (const row of rows) zones.set(row, zone);
  }
  return zones;
}
