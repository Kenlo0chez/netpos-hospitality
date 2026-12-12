export const dynamic = "force-dynamic";

export function GET() {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Windhoek", year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(new Date());
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
  return Response.json({
    date: `${part("year")}-${part("month")}-${part("day")}`,
    timeZone: "Africa/Windhoek"
  }, { headers: { "Cache-Control": "no-store" } });
}
