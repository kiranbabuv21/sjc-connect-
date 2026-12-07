import { useEffect, useId, useRef, useState } from 'react'
import { Html5Qrcode } from 'html5-qrcode'
import { Camera, CircleX, LoaderCircle } from 'lucide-react'

interface QRScannerProps {
  onScan: (value: string) => Promise<void>
  onClose: () => void
}

export default function QRScanner({ onScan, onClose }: QRScannerProps) {
  const readerId = useId().replaceAll(':', '')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const onScanRef = useRef(onScan)
  const onCloseRef = useRef(onClose)

  useEffect(() => { onScanRef.current = onScan }, [onScan])
  useEffect(() => { onCloseRef.current = onClose }, [onClose])

  useEffect(() => {
    let scanner: Html5Qrcode | null = null
    let disposed = false
    const start = async () => {
      scanner = new Html5Qrcode(readerId)
      try {
        await scanner.start({ facingMode: 'environment' }, { fps: 8, qrbox: { width: 230, height: 230 } }, async (decoded) => {
          if (disposed) return
          setBusy(true)
          try {
            await onScanRef.current(decoded)
            await scanner?.stop()
            onCloseRef.current()
          } catch (scanError) {
            setError(scanError instanceof Error ? scanError.message : 'Unable to record this scan.')
            setBusy(false)
          }
        }, () => undefined)
      } catch {
        setError('Camera access is unavailable. Check browser permissions or use the manual verification option.')
      }
    }
    void start()
    return () => {
      disposed = true
      if (scanner?.isScanning) void scanner.stop().catch(() => undefined)
    }
  }, [readerId])

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section className="scanner-dialog" role="dialog" aria-modal="true" aria-labelledby="scanner-title">
        <div className="dialog-heading"><div><span className="eyebrow">DRIVER TOOL</span><h2 id="scanner-title">Scan student QR</h2></div><button className="icon-button" onClick={onClose} aria-label="Close scanner"><CircleX size={19} /></button></div>
        <div className="camera-shell"><div id={readerId} /><div className="camera-label"><Camera size={15} /> Keep the code inside the frame</div></div>
        {busy && <p className="inline-status"><LoaderCircle className="spin" size={16} /> Validating attendance…</p>}
        {error && <p className="error-banner">{error}</p>}
      </section>
    </div>
  )
}