import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'

type TripOutcomeDay = { day: string; onTime: number; delayed: number }

export default function ReportsChart({ data }: { data: TripOutcomeDay[] }) {
  return (
    <div className="chart-box">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 12, right: 8, left: -24, bottom: 0 }}>
          <defs>
            <linearGradient id="onTimeFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#5f8e78" stopOpacity={0.25} />
              <stop offset="100%" stopColor="#5f8e78" stopOpacity={0.01} />
            </linearGradient>
          </defs>
          <CartesianGrid stroke="#e8e9e3" vertical={false} />
          <XAxis dataKey="day" axisLine={false} tickLine={false} tick={{ fill: '#89918a', fontSize: 11 }} dy={9} />
          <YAxis axisLine={false} tickLine={false} tick={{ fill: '#89918a', fontSize: 11 }} allowDecimals={false} />
          <Tooltip contentStyle={{ border: '1px solid #e3e5df', borderRadius: 5, fontSize: 12 }} />
          <Area type="monotone" dataKey="onTime" name="Arrived by schedule" stackId="1" stroke="#5f8e78" strokeWidth={2.5} fill="url(#onTimeFill)" />
          <Area type="monotone" dataKey="delayed" name="Arrived after schedule" stackId="1" stroke="#cc765f" strokeWidth={2} fill="#cc765f" fillOpacity={0.12} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  )
}
