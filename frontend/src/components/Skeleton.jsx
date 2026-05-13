export function SkeletonCard() {
  return (
    <div className="rounded-2xl border border-border bg-card p-5 shadow-card">
      <div className="flex items-start justify-between mb-4">
        <div>
          <div className="skeleton h-4 w-32 rounded mb-2" />
          <div className="skeleton h-3 w-20 rounded" />
        </div>
        <div className="skeleton h-6 w-16 rounded-full" />
      </div>
      <div className="skeleton h-3 w-full rounded mb-2" />
      <div className="skeleton h-3 w-3/4 rounded mb-4" />
      <div className="flex gap-2 mt-4 pt-4 border-t border-border">
        <div className="skeleton h-8 w-20 rounded-lg" />
        <div className="skeleton h-8 w-20 rounded-lg" />
        <div className="skeleton h-8 w-24 rounded-lg" />
      </div>
    </div>
  )
}

export function SkeletonLine({ w = 'full', h = 4 }) {
  return <div className={`skeleton h-${h} w-${w} rounded`} />
}
