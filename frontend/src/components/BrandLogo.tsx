import { useState } from 'react'

export default function BrandLogo({ className = '' }: { className?: string }) {
  const [unavailable, setUnavailable] = useState(false)
  if (unavailable) return <span className={`logo-text-fallback ${className}`}>SJCIT</span>
  return <img
    className={className}
    src="/sjcit-logo.png"
    alt="SJC Institute of Technology logo"
    onError={() => setUnavailable(true)}
  />
}
