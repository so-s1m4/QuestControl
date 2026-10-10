// Use the saved session and authenticated recorder. Session duration remains
// the game duration; staff time includes preparation and finishing up.
export async function recordSessionWorkTime(client, sessionId, recorderId) {
  const { rows } = await client.query(`
    INSERT INTO work_time_entries(
      user_id,location_id,booking_id,session_id,booking_snapshot,arrived_at,left_at,note,created_by
    )
    SELECT $2,r.location_id,s.booking_id,s.id,
      jsonb_build_object('reference',s.booking_id::text,'customerName',b.customer_name,
        'productName',COALESCE(g.name,b.product_name),'startsAt',s.started_at,'roomName',r.name),
      s.started_at-interval '30 minutes',s.ended_at+interval '30 minutes',
      'Запись сессии: 30 минут до и после',$2
    FROM sessions s JOIN rooms r ON r.id=s.room_id
      LEFT JOIN bookings b ON b.id=s.booking_id LEFT JOIN games g ON g.id=s.game_id
    WHERE s.id=$1
    ON CONFLICT(session_id) DO NOTHING
    RETURNING *
  `, [sessionId, recorderId]);
  if (rows[0]) return rows[0];
  const existing = (await client.query("SELECT * FROM work_time_entries WHERE session_id=$1", [sessionId])).rows[0];
  if (!existing) throw new Error("SESSION_WORK_TIME_NOT_CREATED");
  return existing;
}
