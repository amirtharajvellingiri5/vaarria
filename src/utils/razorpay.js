// Razorpay checkout pulls ~0.8 MB of scripts, so load it only where payment happens (Bag),
// not in index.html where it slowed every page. Same lazy pattern as utils/turnstile.js.
let script
export const loadRazorpay = () =>
  window.Razorpay
    ? Promise.resolve()
    : (script ??= new Promise((resolve, reject) => {
        const s = document.createElement('script')
        s.src = 'https://checkout.razorpay.com/v1/checkout.js'
        s.onload = resolve
        s.onerror = () => { script = null; reject(new Error('Razorpay failed to load')) }
        document.head.appendChild(s)
      }))
