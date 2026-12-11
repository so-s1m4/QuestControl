import { krampusRoomId } from "./krampus-power.js";

// Only the timer's FINISH action may reset the physical room. A stale tab
// must never reset a later game or change the original end time.
export async function finishKrampusSession({ db, sessionId, canCommand, roomAgentRequest }) {
  const { rows: [session] } = await db.query(
    `UPDATE sessions SET status='FINISHED', ended_at=now()
     WHERE id=$1 AND room_id=$2 AND status IN ('RUNNING','PAUSED')
     RETURNING *`,
    [sessionId, krampusRoomId]
  );
  if (!session) return null;
  if (!canCommand) return { session, roomReset: "forbidden" };

  // The timer is already finished. Never retry a physical command on timeout.
  let result;
  try {
    result = await roomAgentRequest(krampusRoomId, "krampus", {
      operation: "command", command: "ADMIN RESET",
    }, 8000, { requireIdle: true });
  } catch (error) {
    console.error("Krampus reset failed", sessionId, error);
    result = { success: false, error: "RESET_REQUEST_FAILED" };
  }
  const roomReset = result?.error === "ROOM_IN_USE" ? "in_use"
    : result?.success && result.result?.ok !== false && result.result?.success !== false
      ? "accepted" : "unconfirmed";
  return { session, roomReset, result };
}
