import React, { useEffect, useMemo, useState } from 'react'
import {
  Search,
  RefreshCw,
  Loader2,
  AlertTriangle,
  ChevronDown,
  Package,
  Printer,
  Copy,
  Check,
  Truck,
  MapPin,
  Phone,
  CreditCard,
  IndianRupee,
  ChevronLeft,
  ChevronRight,
  MessageCircle,
  RotateCcw,
} from 'lucide-react'

import AdminNav from '../AdminNav'

import { ORDERS_URL } from '../../config'
import { useAuthStore } from '../../store/authStore'
import { COURIERS, courierUrl } from '../../couriers'
import { ORDER_STATUS_KEYS, NO_COD_DUE_STATUSES } from '../../constants/orderStatus'
import { authHeaders } from '../../utils/authHeaders'
const ORDERS_API_BASE = ORDERS_URL
const CDN = 'https://cdn.vaarria.com/app/images/'
const PER_PAGE = 10

const STATUSES = ORDER_STATUS_KEYS

const FILTERS_KEY = 'adminOrderFilters'
const savedFilters = (() => {
  try {
    const f = JSON.parse(localStorage.getItem(FILTERS_KEY)) || {}
    if (!Array.isArray(f.statusFilter)) delete f.statusFilter
    return f
  } catch {
    return {}
  }
})()

// created_at is stamped in IST (yyyymmdd…), so compare against the IST calendar day
const istDay = (offset) =>
  new Date(Date.now() + offset * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }).replaceAll('-', '')

// ponytail: item_status RETURN_INITIATED only marks WHICH lines are coming
// back — it never advances. A returned line takes its stage from the order
// status, so it can't read "Returning" under a "Partially Returned" order.
const RETURN_STAGES = ['RETURN_INITIATED', 'RETURNED', 'REFUND_INITIATED', 'REFUND_CREDITED']
const returnStage = (orderStatus) => {
  const base = String(orderStatus || '').replace('PARTIAL_', '')
  return RETURN_STAGES.includes(base) ? base : null
}

const STATUS_STYLES = {
  CREATED:          'bg-stone-500/10 text-stone-400 border-stone-500/20',
  PLACED:           'bg-violet-500/10 text-violet-400 border-violet-500/20',
  CONFIRMED:        'bg-sky-500/10 text-sky-400 border-sky-500/20',
  SHIPPED:          'bg-amber-500/10 text-amber-400 border-amber-500/20',
  OUT:              'bg-cyan-500/10 text-cyan-400 border-cyan-500/20',
  DELIVERED:        'bg-emerald-500/10 text-emerald-400 border-emerald-500/20',
  CANCELLED:        'bg-rose-500/10 text-rose-400 border-rose-500/20',
  RETURN_INITIATED: 'bg-orange-500/10 text-orange-400 border-orange-500/20',
  RETURNED:         'bg-stone-500/10 text-stone-400 border-stone-500/20',
  REFUND_INITIATED: 'bg-indigo-500/10 text-indigo-400 border-indigo-500/20',
  REFUND_CREDITED:  'bg-emerald-500/10 text-emerald-400 border-emerald-500/20',
  PARTIAL_RETURN_INITIATED: 'bg-orange-500/10 text-orange-400 border-orange-500/20',
  PARTIAL_RETURNED:         'bg-stone-500/10 text-stone-400 border-stone-500/20',
  PARTIAL_REFUND_INITIATED: 'bg-indigo-500/10 text-indigo-400 border-indigo-500/20',
  PARTIAL_REFUND_CREDITED:  'bg-emerald-500/10 text-emerald-400 border-emerald-500/20',
}

const formatINR = (n) => `₹${Number(n || 0).toLocaleString('en-IN')}`

const PAYMENT_MODE_LABEL = {
  PREPAID: 'Prepaid (online)',
  COD: '₹49 Advance + COD',
  FULL_COD: 'Full Cash on Delivery',
}

// Only CANCELLED hides its refund state — REFUND_INITIATED / REFUND_CREDITED
// already say it in the status badge, so adding a second pill there is noise.
// A cancelled order owes a refund only if money was actually captured online:
// same rule as _online_refund_due in orders.py, which fires the ops alert.
// ponytail: derived, add a real refund_status field only if partial refunds happen.
// Refund a cancellation owes: only what was captured online. Backend stamps
// cancel_refund at cancel time; fallback covers orders cancelled before that.
const cancelRefund = (order) =>
  order.return_refund ? 0
  : order.cancel_refund ?? (order.status !== 'CANCELLED' || order.payment_status !== 'PAID' ? 0
    : order.payment_method === 'PREPAID' ? Number(order.total) || 0
    : Number(order.paid_online) || 0)
const needsRefund = (order) => order.status === 'CANCELLED' && cancelRefund(order) > 0

// What admin must do next; null once the order is settled (delivered, refund
// credited, or cancelled with nothing captured online).
const nextAction = (order) => {
  const refund = order.return_refund || cancelRefund(order)
  const amt = refund > 0 ? ` Rs.${Number(refund).toLocaleString('en-IN')}` : ''
  switch (order.status.replace(/^PARTIAL_/, '')) {
    case 'CREATED': case 'PLACED': return 'Confirm Order'
    case 'CONFIRMED': return 'Ship Order'
    case 'SHIPPED': return 'Mark Out for Delivery'
    case 'OUT': return 'Mark Delivered'
    case 'CANCELLED': return needsRefund(order) ? `Initiate Refund${amt}` : null
    case 'RETURN_INITIATED': return 'Mark Returned'
    case 'RETURNED': return `Initiate Refund${amt}`
    case 'REFUND_INITIATED': return `Credit Refund${amt}`
    default: return null
  }
}

// COD cash is collected at handover, so a DELIVERED order is settled whatever
// the stored payment_status says. The backend only started flipping PENDING_COD
// to PAID on delivery, so rows delivered before that still read PENDING_COD.
const paymentSettled = (order) => order.payment_status === 'PAID' || order.status === 'DELIVERED'

// backend stamp is yyyymmddhhmmssmmm, not ISO — parse the first 14 chars manually
const parseStamp = (s) => {
  if (!s || s.length < 14) return null
  return new Date(
    +s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8),
    +s.slice(8, 10), +s.slice(10, 12), +s.slice(12, 14),
  )
}

const ARCHIVE_AFTER_DAYS = 8
const isArchived = (o) => {
  if (o.status !== 'DELIVERED') return false
  const deliveredAt = parseStamp(o.updated_at)
  if (!deliveredAt) return false
  return Date.now() - deliveredAt.getTime() >= ARCHIVE_AFTER_DAYS * 86400000
}

const addressLines = (a) =>
  [
    a?.line1,
    a?.line2,
    a?.landmark,
    [a?.city, a?.state].filter(Boolean).join(', '),
    a?.pin ? `PIN: ${a.pin}` : '',
  ].filter(Boolean)

const shippableItems = (order) =>
  (order.items || []).filter((i) => i.item_status !== 'QC_FAILED')

const itemUnits = (order) => (order.items || []).reduce((s, i) => s + (i.quantity || 1), 0)

// Splits the lumped order-level discount into its two real components:
// catalog/MRP markdown (baked into item.price) and payment-method discount
// (2% prepaid / 1% COD), on top of the already-separate special_discount (coupon).
const splitDiscounts = (order) => {
  const itemTotal = (order.items || []).reduce((s, i) => s + (i.price || 0) * (i.quantity || 1), 0)
  const specialDiscount = order.special_discount || 0
  const catalogDiscount = Math.max(0, (order.mrp || 0) - itemTotal)
  const paymentDiscount = Math.max(0, itemTotal - specialDiscount - (order.total || 0))
  return { catalogDiscount, specialDiscount, paymentDiscount }
}

const itemDisplayPrice = (item) =>
  item.coupon_discount > 0 ? item.price - Math.round(item.coupon_discount / (item.quantity || 1)) : item.price

// "PAID" only when the full amount is in; a COD order with just the advance
// captured reads "₹49 PAID" until the cash is collected at delivery.
const paymentLabel = (order) =>
  order.payment_method === 'COD' && order.payment_status === 'PAID' && order.status !== 'DELIVERED'
    ? `${formatINR(order.paid_online ?? 49)} PAID`
    : paymentSettled(order) ? 'PAID' : order.payment_status

// Per-line money trail: MRP → sale price → coupon → payment-method discount → final.
// Payment discount is order-level, spread pro-rata like printInvoice so lines sum to the total.
function PriceBreakdown({ order }) {
  const items = order.items || []
  const { paymentDiscount } = splitDiscounts(order)
  const afterCoupon = items.reduce((s, i) => s + itemDisplayPrice(i) * (i.quantity || 1), 0)
  const payShare = afterCoupon > 0 ? paymentDiscount / afterCoupon : 0
  const rows = items.map((i) => {
    const qty = i.quantity || 1
    const mrp = (i.mrp || i.price || 0) * qty
    const sale = (i.price || 0) * qty
    const coupon = sale - itemDisplayPrice(i) * qty
    const pay = (sale - coupon) * payShare
    return { id: i.id, name: i.name, size: i.size, qty, mrp, sale, coupon, pay, final: sale - coupon - pay }
  })
  const sum = (k) => rows.reduce((s, r) => s + r[k], 0)
  const r = (n) => formatINR(Math.round(n))
  const neg = (n) => (Math.round(n) ? `-${r(n)}` : '—')
  const payCol = order.payment_method === 'PREPAID' ? 'Prepaid Disc' : 'COD Disc'
  // ponytail: px-1 (not 1.5) so the Qty column still fits the narrow order card
  const cell = 'px-1 py-1 text-right whitespace-nowrap'
  const advance = order.payment_method === 'COD' ? Math.max(0, order.total - codBalance(order)) : 0

  return (
    <div className='mt-2 overflow-x-auto'>
      <table className='w-full text-[11px] text-stone-300'>
        <thead className='text-stone-500'>
          <tr className='border-b border-stone-800'>
            <th className={cell}>Qty</th>
            <th className={cell}>MRP</th>
            <th className={cell}>Sale</th>
            <th className={cell}>Coupon</th>
            <th className={cell}>{payCol}</th>
            <th className={cell}>Final</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <React.Fragment key={row.id}>
            <tr>
              <td colSpan={6} className='px-1.5 pt-1.5 text-stone-400 max-w-0' title={row.name}>
                {/* Size sits outside the truncation so a long name can't hide it. */}
                <div className='flex gap-1.5'>
                  <span className='truncate'>{row.name}</span>
                  {row.size && <span className='shrink-0 font-semibold text-stone-200'>· {row.size}</span>}
                </div>
              </td>
            </tr>
            <tr className='border-b border-stone-800/60'>
              <td className={cell}>{row.qty}</td>
              <td className={`${cell} text-stone-500 line-through`}>{r(row.mrp)}</td>
              <td className={cell}>{r(row.sale)}</td>
              <td className={`${cell} text-emerald-400`}>{neg(row.coupon)}</td>
              <td className={`${cell} text-emerald-400`}>{neg(row.pay)}</td>
              <td className={`${cell} font-semibold text-stone-100`}>{r(row.final)}</td>
            </tr>
            </React.Fragment>
          ))}
        </tbody>
        <tfoot className='font-semibold bg-amber-500/10'>
          <tr><td colSpan={6} className='px-1.5 pt-1.5 text-amber-400'>Total</td></tr>
          <tr>
            <td className={cell}>{sum('qty')}</td>
            <td className={`${cell} text-stone-500 line-through`}>{r(sum('mrp'))}</td>
            <td className={cell}>{r(sum('sale'))}</td>
            <td className={`${cell} text-emerald-400`}>{neg(sum('coupon'))}</td>
            <td className={`${cell} text-emerald-400`}>{neg(sum('pay'))}</td>
            <td className={`${cell} text-amber-300`}>{formatINR(order.total)}</td>
          </tr>
        </tfoot>
      </table>
      {order.payment_method !== 'PREPAID' && (
        <p className='text-[11px] text-stone-500 mt-1.5'>
          {advance > 0 && <>Paid online: <b className='text-emerald-400'>{formatINR(advance)}</b> · </>}
          {order.status === 'DELIVERED' ? 'Collected' : 'To collect'} at door: <b className='text-amber-400'>{formatINR(codBalance(order))}</b>
        </p>
      )}
    </div>
  )
}

// ponytail: seller state hardcoded to match the registered office shown
// elsewhere (OrderDetailsModal, ContactUs) — promote to a shared constant
// if a GSTIN/second warehouse state ever gets added.
const SELLER_STATE = 'Karnataka'

// prices are GST-inclusive, so tax is extracted out of lineTotal rather than added on top
const gstSplit = (lineTotal, gstRate, isIntraState) => {
  const taxable = gstRate > 0 ? lineTotal / (1 + gstRate / 100) : lineTotal
  const gstAmount = lineTotal - taxable
  return {
    taxable,
    cgst: isIntraState ? gstAmount / 2 : 0,
    sgst: isIntraState ? gstAmount / 2 : 0,
    igst: isIntraState ? 0 : gstAmount,
  }
}

// Cash still owed at the door (total minus the online advance).
const codBalance = (order) =>
  order.cod_remaining ?? (order.payment_method === 'COD' ? order.total - (order.paid_online ?? 49) : order.total)
// What the courier must collect: nothing for prepaid or already-delivered orders.
const codDue = (order) =>
  order.payment_method === 'PREPAID' || order.status === 'DELIVERED' ? 0 : Math.max(0, codBalance(order))

const inr = (n) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`

// ─── Tax invoice / courier slip ───────────────────────────────────────────────
// courier=false → full tax invoice (every offer deducted, GST on the net price).
// courier=true  → slip for the parcel: no prices, only the cash to collect.
const printInvoice = (order, courier = false) => {
  const win = window.open('', '_blank')
  if (!win) return

  const a = order.address || {}
  const { catalogDiscount, specialDiscount, paymentDiscount } = splitDiscounts(order)
  const isIntraState = (a.state || '').trim().toLowerCase() === SELLER_STATE.toLowerCase()
  const isCod = order.payment_method !== 'PREPAID'
  const fullyPaid = isCod ? order.status === 'DELIVERED' : paymentSettled(order)
  const advance = order.payment_method === 'COD' ? Math.max(0, order.total - codBalance(order)) : 0
  const collect = codDue(order)

  // Payment-method discount is order-level; spread it pro-rata over the lines so
  // line amounts add up to the order total and GST is extracted from the net price.
  const afterCoupon = (order.items || []).reduce((s, i) => s + itemDisplayPrice(i) * (i.quantity || 1), 0)
  const netFactor = afterCoupon > 0 ? Math.max(0, 1 - paymentDiscount / afterCoupon) : 1

  let totalCgst = 0
  let totalSgst = 0
  let totalIgst = 0

  // QC-failed items are not shipped, so they're excluded from the slip
  const rows = shippableItems(order)
    .map((item) => {
      const qty = item.quantity || 1
      const unit = itemDisplayPrice(item) * netFactor
      const lineTotal = unit * qty
      const gstRate = item.gst || 0
      const { cgst, sgst, igst } = gstSplit(lineTotal, gstRate, isIntraState)
      totalCgst += cgst
      totalSgst += sgst
      totalIgst += igst
      const name = `${item.name || ''}${item.size ? ` (Size: ${item.size})` : ''}`
      if (courier) return `<tr><td>${name}</td><td style="text-align:center">${qty}</td></tr>`
      const gstCols = isIntraState
        ? `<td style="text-align:right">₹${cgst.toFixed(2)}</td><td style="text-align:right">₹${sgst.toFixed(2)}</td>`
        : `<td style="text-align:right">₹${igst.toFixed(2)}</td>`
      return `
        <tr>
          <td>${name}</td>
          <td style="text-align:center">${qty}</td>
          <td style="text-align:right">${inr(item.mrp || item.price)}</td>
          <td style="text-align:right">${inr(unit)}</td>
          <td style="text-align:right">${gstRate}%</td>
          ${gstCols}
          <td style="text-align:right">${inr(lineTotal)}</td>
        </tr>`
    })
    .join('')

  const gstHeaderCols = isIntraState ? `<th>CGST</th><th>SGST</th>` : `<th>IGST</th>`
  const badge = courier
    ? (collect > 0 ? 'COD' : 'PREPAID')
    : isCod ? (fullyPaid ? 'PAID' : 'COD') : (fullyPaid ? 'PREPAID' : order.payment_status)

  const invoiceBody = `
  <table>
    <thead><tr><th>Item</th><th>Qty</th><th>MRP</th><th>Net Price</th><th>GST</th>${gstHeaderCols}<th>Amount</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>

  <div class="totals">
    <div><span>MRP Total</span><span>${inr(order.mrp || order.total)}</span></div>
    ${catalogDiscount ? `<div style="color:#16a34a"><span>MRP Discount</span><span>-${inr(catalogDiscount)}</span></div>` : ''}
    ${specialDiscount ? `<div style="color:#16a34a"><span>Special Discount</span><span>-${inr(specialDiscount)}</span></div>` : ''}
    ${paymentDiscount ? `<div style="color:#16a34a"><span>${isCod ? 'COD' : 'Prepaid'} Discount</span><span>-${inr(paymentDiscount)}</span></div>` : ''}
    ${order.delivery ? `<div><span>Delivery</span><span>${inr(order.delivery)}</span></div>` : ''}
    <div class="grand"><span>Order Total ${fullyPaid ? '(Paid)' : ''}</span><span>${inr(order.total)}</span></div>
    <div class="muted"><span>Incl. ${isIntraState ? `CGST ₹${totalCgst.toFixed(2)} + SGST ₹${totalSgst.toFixed(2)}` : `IGST ₹${totalIgst.toFixed(2)}`}</span></div>
    ${!fullyPaid && advance > 0 ? `<div><span>Paid Online (Advance)</span><span>-${inr(advance)}</span></div>` : ''}
    ${!fullyPaid && isCod ? `<div class="grand"><span>Balance on Delivery</span><span>${inr(collect)}</span></div>` : ''}
  </div>`

  const courierBody = `
  <table>
    <thead><tr><th>Item</th><th>Qty</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>

  <div class="collect">
    ${collect > 0
      ? `CASH TO COLLECT ON DELIVERY<span class="amt">${inr(collect)}</span>`
      : `PREPAID — DO NOT COLLECT CASH<span class="amt">₹0</span>`}
  </div>`

  win.document.write(`<!DOCTYPE html>
<html>
<head>
  <title>${courier ? 'Courier-Slip' : 'Invoice'}-${order.id}</title>
  <style>
    body { font-family: 'Segoe UI', Arial, sans-serif; color: #1d2433; padding: 32px; font-size: 13px; }
    .top { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #1d2433; padding-bottom: 12px; }
    .brand { color: #A65A66; font-size: 26px; font-weight: 800; margin: 0; }
    .muted { color: #6b7280; font-size: 12px; }
    .grid { display: flex; gap: 24px; margin-top: 18px; }
    .box { flex: 1; border: 1.5px solid #1d2433; border-radius: 8px; padding: 14px; }
    .box h3 { margin: 0 0 8px; font-size: 11px; text-transform: uppercase; letter-spacing: 1px; color: #6b7280; }
    .shipto { font-size: 15px; line-height: 1.7; }
    .shipto .name { font-size: 17px; font-weight: 700; }
    table { width: 100%; border-collapse: collapse; margin-top: 20px; }
    th { text-align: left; border-bottom: 2px solid #1d2433; padding: 8px 6px; font-size: 11px; text-transform: uppercase; letter-spacing: 0.5px; }
    th:nth-child(2) { text-align: center; } th:not(:first-child):not(:nth-child(2)) { text-align: right; }
    td { border-bottom: 1px solid #e5e7eb; padding: 8px 6px; }
    .totals { margin-top: 14px; margin-left: auto; width: 240px; }
    .totals div { display: flex; justify-content: space-between; padding: 4px 0; }
    .grand { border-top: 1.5px solid #1d2433; font-weight: 700; padding-top: 8px !important; font-size: 15px; }
    .paid { display: inline-block; margin-top: 6px; padding: 3px 10px; border: 1.5px solid #16a34a; color: #16a34a; border-radius: 4px; font-weight: 700; font-size: 12px; }
    .collect { margin-top: 24px; border: 2.5px solid #1d2433; border-radius: 8px; padding: 18px; text-align: center; font-weight: 700; font-size: 14px; letter-spacing: 1px; }
    .collect .amt { display: block; margin-top: 6px; font-size: 32px; }
    .footer { margin-top: 36px; font-size: 11px; color: #6b7280; text-align: center; }
  </style>
</head>
<body>
  <div class="top">
    <div>
      <img src="${window.location.origin}/vlogo.webp" alt="Vaarria" style="height:40px;object-fit:contain;display:block;margin-bottom:6px;"/>
      <p class="muted">www.vaarria.com · Women's Ethnic Wear</p>
    </div>
    <div style="text-align:right">
      <p style="margin:0;font-weight:700;font-size:15px">Order #${order.id}</p>
      <p class="muted" style="margin:4px 0 0">Date: ${order.date}</p>
      <span class="paid">${badge}</span>
    </div>
  </div>

  <div class="grid">
    <div class="box">
      <h3>Ship To</h3>
      <div class="shipto">
        <div class="name">${a.name || ''}</div>
        ${addressLines(a).join('<br/>')}
        ${a.phone ? `<br/><b>Phone: ${a.phone}</b>` : ''}
      </div>
    </div>
    <div class="box">
      <h3>Shipment</h3>
      <p style="margin:0;line-height:1.9">
        Courier: <b>${order.tracking?.provider || '—'}</b><br/>
        AWB / Tracking ID: <b>${order.tracking?.id || '—'}</b><br/>
        Items: <b>${shippableItems(order).reduce((s, i) => s + (i.quantity || 1), 0)}</b><br/>
        ${courier ? '' : `Payment ID: ${order.payment_id || '—'}`}
      </p>
    </div>
  </div>

  ${courier ? courierBody : invoiceBody}

  <p class="footer">${courier ? 'Shipping slip for courier use.' : 'This is a computer generated invoice.'} Thank you for shopping with Vaarria.</p>
</body>
</html>`)
  win.document.close()
  win.focus()
  win.print()
}


// ─── Small bits ───────────────────────────────────────────────────────────────

const StatusBadge = ({ status }) => (
  <span
    className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold border ${STATUS_STYLES[status] || STATUS_STYLES.CREATED}`}
  >
    {status}
  </span>
)

const CopyBtn = ({ text }) => {
  const [copied, setCopied] = useState(false)
  return (
    <button
      onClick={(e) => {
        e.stopPropagation()
        navigator.clipboard?.writeText(text)
        setCopied(true)
        setTimeout(() => setCopied(false), 1200)
      }}
      className='p-1 rounded text-stone-500 hover:text-stone-200 hover:bg-stone-800 transition-colors'
      title='Copy'
    >
      {copied ? <Check size={12} className='text-emerald-400' /> : <Copy size={12} />}
    </button>
  )
}

const Field = ({ label, children }) => (
  <div>
    <label className='block text-[10px] font-semibold uppercase tracking-widest text-stone-500 mb-1'>
      {label}
    </label>
    {children}
  </div>
)

const inputCls =
  'w-full px-3 py-2 bg-stone-900 border border-stone-700 rounded-lg text-sm text-stone-100 placeholder-stone-600 focus:outline-none focus:border-rose-500 transition-colors'

// ─── QC Fail modal ────────────────────────────────────────────────────────────

const QC_REASONS = [
  'Damaged in QC check',
  'Print / colour defect',
  'Stitching issue',
  'Wrong size received from vendor',
  'Out of stock',
]

function QCFailModal({ order, item, onClose, onDone, setToast }) {
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const submit = async () => {
    if (!reason.trim()) return
    setSaving(true)
    setError('')
    try {
      const res = await fetch(
        `${ORDERS_API_BASE}/admin/orders/${order.id}/items/${item.id}/qc-fail`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', ...authHeaders() },
          body: JSON.stringify({ reason: reason.trim() }),
        },
      )
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.detail || 'Update failed')
      setToast('Item marked as QC Failed')
      onDone()
    } catch (e) {
      setError(e.message || 'Update failed')
      setSaving(false)
    }
  }

  return (
    <div
      onClick={(e) => e.target === e.currentTarget && !saving && onClose()}
      className='fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4'
    >
      <div className='w-full max-w-md bg-stone-950 border border-stone-800 rounded-2xl overflow-hidden shadow-2xl'>
        <div className='flex items-center gap-3 px-6 py-4 border-b border-stone-800 bg-stone-900/50'>
          <div className='w-8 h-8 rounded-lg bg-rose-500/10 flex items-center justify-center'>
            <AlertTriangle size={14} className='text-rose-400' />
          </div>
          <div>
            <h3 className='text-sm font-bold text-stone-100'>Mark Item as QC Failed</h3>
            <p className='text-xs text-stone-500'>
              {item.name}{item.size ? ` · Size ${item.size}` : ''} · Order #{order.id}
            </p>
          </div>
        </div>

        <div className='p-6 space-y-3'>
          <p className='text-xs text-stone-400'>
            The customer will see this item as <b className='text-rose-400'>QC Failed</b> along
            with the reason you enter. It will be excluded from the shipping slip.
          </p>

          <div className='flex flex-wrap gap-1.5'>
            {QC_REASONS.map((r) => (
              <button
                key={r}
                onClick={() => setReason(r)}
                className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border transition-colors ${
                  reason === r
                    ? 'border-rose-500 text-rose-400 bg-rose-500/10'
                    : 'border-stone-700 text-stone-400 hover:border-stone-500'
                }`}
              >
                {r}
              </button>
            ))}
          </div>

          <textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={3}
            placeholder='Reason shown to the customer…'
            className='w-full px-3 py-2 bg-stone-900 border border-stone-700 rounded-lg text-sm text-stone-100 placeholder-stone-600 focus:outline-none focus:border-rose-500 transition-colors resize-none'
          />

          {error && (
            <p className='text-xs text-rose-400 flex items-center gap-1.5'>
              <AlertTriangle size={12} /> {error}
            </p>
          )}
        </div>

        <div className='flex items-center justify-end gap-3 px-6 py-4 border-t border-stone-800 bg-stone-900/30'>
          <button
            onClick={onClose}
            disabled={saving}
            className='px-4 py-2 rounded-xl text-sm font-semibold border border-stone-700 text-stone-300 hover:border-stone-500 transition-colors disabled:opacity-40'
          >
            Cancel
          </button>
          <button
            onClick={submit}
            disabled={saving || !reason.trim()}
            className='flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold bg-rose-600 hover:bg-rose-700 text-white transition-colors disabled:opacity-50'
          >
            {saving ? (
              <>
                <Loader2 size={13} className='animate-spin' /> Saving…
              </>
            ) : (
              'Mark QC Failed'
            )}
          </button>
        </div>
      </div>
    </div>
  )
}

// ─── Ship modal ───────────────────────────────────────────────────────────────

function ShipModal({ order, onClose, onDone, setToast }) {
  const [provider, setProvider] = useState(order.tracking?.provider || 'Shiprocket')
  const [trackingId, setTrackingId] = useState(order.tracking?.id || '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const submit = async () => {
    if (!trackingId.trim()) return
    setSaving(true)
    setError('')
    try {
      // Save tracking first so the SHIPPED dispatch SMS picks up the courier/AWB info.
      const trackRes = await fetch(`${ORDERS_API_BASE}/admin/orders/${order.id}/tracking`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({
          provider,
          tracking_id: trackingId.trim(),
          tracking_url: courierUrl(provider, trackingId.trim()) || null,
        }),
      })
      const trackData = await trackRes.json().catch(() => ({}))
      if (!trackRes.ok) throw new Error(trackData.detail || 'Failed to save tracking')

      // Only fire the status transition if the order isn't already SHIPPED (or beyond) —
      // this modal also serves as the general "Update Tracking" editor.
      if (order.status !== 'SHIPPED') {
        const statusRes = await fetch(`${ORDERS_API_BASE}/admin/orders/${order.id}/status`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', ...authHeaders() },
          body: JSON.stringify({ status: 'SHIPPED' }),
        })
        const statusData = await statusRes.json().catch(() => ({}))
        if (!statusRes.ok) throw new Error(statusData.detail || 'Failed to update status')
      }

      setToast(order.status !== 'SHIPPED' ? 'Order marked as Shipped' : 'Tracking updated')
      onDone()
    } catch (e) {
      setError(e.message || 'Update failed')
      setSaving(false)
    }
  }

  const isTransition = order.status !== 'SHIPPED'

  return (
    <div
      onClick={(e) => e.target === e.currentTarget && !saving && onClose()}
      className='fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4'
    >
      <div className='w-full max-w-md bg-stone-950 border border-stone-800 rounded-2xl overflow-hidden shadow-2xl'>
        <div className='flex items-center gap-3 px-6 py-4 border-b border-stone-800 bg-stone-900/50'>
          <div className='w-8 h-8 rounded-lg bg-amber-500/10 flex items-center justify-center'>
            <Truck size={14} className='text-amber-400' />
          </div>
          <div>
            <h3 className='text-sm font-bold text-stone-100'>{isTransition ? 'Mark Order as Shipped' : 'Update Tracking'}</h3>
            <p className='text-xs text-stone-500'>Order #{order.id}</p>
          </div>
        </div>

        <div className='p-6 space-y-3'>
          <div className='grid grid-cols-2 gap-2'>
            <Field label='Courier'>
              <select
                value={provider}
                onChange={(e) => setProvider(e.target.value)}
                className={inputCls}
              >
                {COURIERS.map((c) => (
                  <option key={c.name} value={c.name}>{c.name}</option>
                ))}
              </select>
            </Field>
            <Field label='Tracking / AWB ID'>
              <input
                value={trackingId}
                onChange={(e) => setTrackingId(e.target.value)}
                placeholder='AWB123456789'
                className={inputCls}
              />
            </Field>
          </div>

          {error && (
            <p className='text-xs text-rose-400 flex items-center gap-1.5'>
              <AlertTriangle size={12} /> {error}
            </p>
          )}
        </div>

        <div className='flex items-center justify-end gap-3 px-6 py-4 border-t border-stone-800 bg-stone-900/30'>
          <button
            onClick={onClose}
            disabled={saving}
            className='px-4 py-2 rounded-xl text-sm font-semibold border border-stone-700 text-stone-300 hover:border-stone-500 transition-colors disabled:opacity-40'
          >
            Cancel
          </button>
          <button
            onClick={submit}
            disabled={saving || !trackingId.trim()}
            className='flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold bg-gradient-to-r from-rose-500 to-pink-600 text-white transition-colors disabled:opacity-50'
          >
            {saving ? (
              <>
                <Loader2 size={13} className='animate-spin' /> Saving…
              </>
            ) : isTransition ? (
              'Mark Shipped'
            ) : (
              'Save Tracking'
            )}
          </button>
        </div>
      </div>
    </div>
  )
}

// ─── Return pickup-date modal ───────────────────────────────────────────────────

function ReturnPickupModal({ order, status, onClose, onDone, setToast }) {
  const today = new Date().toLocaleDateString('en-CA') // YYYY-MM-DD in local time
  const [pickupDate, setPickupDate] = useState(today)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const submit = async () => {
    if (!pickupDate) return
    setSaving(true)
    setError('')
    try {
      const res = await fetch(`${ORDERS_API_BASE}/admin/orders/${order.id}/status`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ status, pickup_date: pickupDate }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.detail || 'Failed to update status')

      setToast(order.status === status ? 'Pickup date updated' : status.startsWith('PARTIAL_') ? 'Partial return initiated' : 'Return initiated')
      onDone()
    } catch (e) {
      setError(e.message || 'Update failed')
      setSaving(false)
    }
  }

  return (
    <div
      onClick={(e) => e.target === e.currentTarget && !saving && onClose()}
      className='fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4'
    >
      <div className='w-full max-w-md bg-stone-950 border border-stone-800 rounded-2xl overflow-hidden shadow-2xl'>
        <div className='flex items-center gap-3 px-6 py-4 border-b border-stone-800 bg-stone-900/50'>
          <div className='w-8 h-8 rounded-lg bg-amber-500/10 flex items-center justify-center'>
            <Truck size={14} className='text-amber-400' />
          </div>
          <div>
            <h3 className='text-sm font-bold text-stone-100'>Schedule Return Pickup</h3>
            <p className='text-xs text-stone-500'>Order #{order.id}</p>
          </div>
        </div>

        <div className='p-6 space-y-3'>
          <Field label='Pickup Date'>
            <input
              type='date'
              value={pickupDate}
              min={today}
              onChange={(e) => setPickupDate(e.target.value)}
              className={inputCls}
            />
          </Field>
          <p className='text-xs text-stone-500'>Sent to the customer in the return-confirmation SMS.</p>

          {error && (
            <p className='text-xs text-rose-400 flex items-center gap-1.5'>
              <AlertTriangle size={12} /> {error}
            </p>
          )}
        </div>

        <div className='flex items-center justify-end gap-3 px-6 py-4 border-t border-stone-800 bg-stone-900/30'>
          <button
            onClick={onClose}
            disabled={saving}
            className='px-4 py-2 rounded-xl text-sm font-semibold border border-stone-700 text-stone-300 hover:border-stone-500 transition-colors disabled:opacity-40'
          >
            Cancel
          </button>
          <button
            onClick={submit}
            disabled={saving || !pickupDate}
            className='flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold bg-gradient-to-r from-rose-500 to-pink-600 text-white transition-colors disabled:opacity-50'
          >
            {saving ? (
              <>
                <Loader2 size={13} className='animate-spin' /> Saving…
              </>
            ) : (
              'Confirm Pickup Date'
            )}
          </button>
        </div>
      </div>
    </div>
  )
}

// ─── Return tracking modal ─────────────────────────────────────────────────────

function ReturnTrackingModal({ order, onClose, onDone, setToast }) {
  const [provider, setProvider] = useState(order.return_tracking?.provider || 'Shiprocket')
  const [trackingId, setTrackingId] = useState(order.return_tracking?.id || '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const submit = async () => {
    if (!trackingId.trim()) return
    setSaving(true)
    setError('')
    try {
      const res = await fetch(`${ORDERS_API_BASE}/admin/orders/${order.id}/return-tracking`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({
          provider,
          tracking_id: trackingId.trim(),
          tracking_url: courierUrl(provider, trackingId.trim()) || null,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.detail || 'Failed to save return tracking')

      setToast('Return tracking updated')
      onDone()
    } catch (e) {
      setError(e.message || 'Update failed')
      setSaving(false)
    }
  }

  return (
    <div
      onClick={(e) => e.target === e.currentTarget && !saving && onClose()}
      className='fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4'
    >
      <div className='w-full max-w-md bg-stone-950 border border-stone-800 rounded-2xl overflow-hidden shadow-2xl'>
        <div className='flex items-center gap-3 px-6 py-4 border-b border-stone-800 bg-stone-900/50'>
          <div className='w-8 h-8 rounded-lg bg-amber-500/10 flex items-center justify-center'>
            <Truck size={14} className='text-amber-400' />
          </div>
          <div>
            <h3 className='text-sm font-bold text-stone-100'>Return Tracking</h3>
            <p className='text-xs text-stone-500'>Order #{order.id}</p>
          </div>
        </div>

        <div className='p-6 space-y-3'>
          <div className='grid grid-cols-2 gap-2'>
            <Field label='Courier'>
              <select
                value={provider}
                onChange={(e) => setProvider(e.target.value)}
                className={inputCls}
              >
                {COURIERS.map((c) => (
                  <option key={c.name} value={c.name}>{c.name}</option>
                ))}
              </select>
            </Field>
            <Field label='Tracking / AWB ID'>
              <input
                value={trackingId}
                onChange={(e) => setTrackingId(e.target.value)}
                placeholder='AWB123456789'
                className={inputCls}
              />
            </Field>
          </div>

          {error && (
            <p className='text-xs text-rose-400 flex items-center gap-1.5'>
              <AlertTriangle size={12} /> {error}
            </p>
          )}
        </div>

        <div className='flex items-center justify-end gap-3 px-6 py-4 border-t border-stone-800 bg-stone-900/30'>
          <button
            onClick={onClose}
            disabled={saving}
            className='px-4 py-2 rounded-xl text-sm font-semibold border border-stone-700 text-stone-300 hover:border-stone-500 transition-colors disabled:opacity-40'
          >
            Cancel
          </button>
          <button
            onClick={submit}
            disabled={saving || !trackingId.trim()}
            className='flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold bg-gradient-to-r from-rose-500 to-pink-600 text-white transition-colors disabled:opacity-50'
          >
            {saving ? (
              <>
                <Loader2 size={13} className='animate-spin' /> Saving…
              </>
            ) : (
              'Save Return Tracking'
            )}
          </button>
        </div>
      </div>
    </div>
  )
}

// ─── Expanded order panel ─────────────────────────────────────────────────────

function OrderActions({ order, onUpdated, setToast }) {
  const [status, setStatus] = useState(order.status)
  const [price, setPrice] = useState(String(order.total))
  const [saving, setSaving] = useState('')
  const [showShipModal, setShowShipModal] = useState(false)
  const [showReturnTrackingModal, setShowReturnTrackingModal] = useState(false)
  const [showReturnPickupModal, setShowReturnPickupModal] = useState(false)
  const [cancelReason, setCancelReason] = useState('')

  const call = async (key, url, body) => {
    setSaving(key)
    try {
      const res = await fetch(url, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: body ? JSON.stringify(body) : undefined,
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.detail || 'Update failed')
      setToast(data.message || 'Updated')
      onUpdated()
    } catch (e) {
      setToast(e.message || 'Update failed')
    } finally {
      setSaving('')
    }
  }

  return (
    <div className='space-y-4'>
      {nextAction(order) && (
        <p className='text-xs font-bold uppercase tracking-wide text-red-500'>
          Next action: {nextAction(order)}
        </p>
      )}
      {/* Status */}
      <Field label='Order Status'>
        <div className='flex gap-2'>
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className={inputCls}
          >
            {STATUSES.map((st) => (
              <option key={st} value={st}>{st}</option>
            ))}
          </select>
          <button
            onClick={() => {
              if (status === 'SHIPPED' && order.status !== 'SHIPPED') {
                setShowShipModal(true)
                return
              }
              // Same-status re-save is allowed here: reschedules the pickup and re-sends the SMS.
              if (status.endsWith('RETURN_INITIATED')) {
                setShowReturnPickupModal(true)
                return
              }
              call('status', `${ORDERS_API_BASE}/admin/orders/${order.id}/status`,
                status === 'CANCELLED' ? { status, cancel_reason: cancelReason.trim() } : { status })
            }}
            disabled={saving === 'status' || (status === order.status && !status.endsWith('RETURN_INITIATED')) || (status === 'CANCELLED' && !cancelReason.trim())}
            className='px-4 py-2 rounded-lg text-xs font-semibold bg-gradient-to-r from-rose-500 to-pink-600 text-white disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap'
          >
            {saving === 'status' ? <Loader2 size={13} className='animate-spin' /> : status === order.status && status.endsWith('RETURN_INITIATED') ? 'Set Pickup Date' : 'Update'}
          </button>
        </div>
      </Field>
      {order.return_pickup_date && returnStage(order.status) === 'RETURN_INITIATED' && (
        <p className='text-xs text-stone-400'>Pickup scheduled: <b className='text-amber-400'>{order.return_pickup_date}</b></p>
      )}
      {/* Money still owed to the customer: shown until the refund is credited. */}
      {order.return_refund > 0 && ['RETURN_INITIATED', 'RETURNED', 'REFUND_INITIATED'].includes(returnStage(order.status)) && (
        <div className='flex items-center justify-between rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2'>
          <span className='text-xs font-semibold uppercase tracking-wide text-emerald-300'>Refund due to customer</span>
          <b className='text-base text-emerald-400'>{formatINR(order.return_refund)}</b>
        </div>
      )}
      {status === 'CANCELLED' && order.status !== 'CANCELLED' && (
        <Field label='Cancellation Reason * (required, shown to customer)'>
          <textarea
            rows={2}
            maxLength={500}
            value={cancelReason}
            onChange={(e) => setCancelReason(e.target.value)}
            placeholder='e.g. Item out of stock'
            className={inputCls}
          />
        </Field>
      )}

      {showShipModal && (
        <ShipModal
          order={order}
          onClose={() => setShowShipModal(false)}
          onDone={() => {
            setShowShipModal(false)
            onUpdated()
          }}
          setToast={setToast}
        />
      )}

      {showReturnPickupModal && (
        <ReturnPickupModal
          order={order}
          status={status}
          onClose={() => setShowReturnPickupModal(false)}
          onDone={() => {
            setShowReturnPickupModal(false)
            onUpdated()
          }}
          setToast={setToast}
        />
      )}

      {/* Price */}
      <div className='grid grid-cols-2 gap-2'>
      <Field label='Total Amount (₹)'>
        <div className='flex gap-2'>
          <input
            type='number'
            min='1'
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            className={inputCls}
          />
          <button
            onClick={() =>
              call('price', `${ORDERS_API_BASE}/admin/orders/${order.id}/price`, {
                total_amount: parseInt(price) || 0,
              })
            }
            disabled={saving === 'price' || parseInt(price) === order.total || !(parseInt(price) > 0)}
            className='px-4 py-2 rounded-lg text-xs font-semibold bg-gradient-to-r from-rose-500 to-pink-600 text-white disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap'
          >
            {saving === 'price' ? <Loader2 size={13} className='animate-spin' /> : 'Save'}
          </button>
        </div>
      </Field>
      <Field label='Net Total after Refund (₹)'>
        <div className={`${inputCls} opacity-80`}>
          {/* A cancelled order keeps nothing: whatever was paid online goes back. */}
          {formatINR(order.status === 'CANCELLED' || cancelRefund(order) > 0 ? 0 : order.total - (order.return_refund || 0))}
          {(order.return_refund || cancelRefund(order)) > 0 && (
            <span className='ml-1 text-[10px] text-stone-500'>(−{formatINR(order.return_refund || cancelRefund(order))} refund)</span>
          )}
        </div>
      </Field>
      </div>

      {/* Tracking */}
      <button
        onClick={() => setShowShipModal(true)}
        className='w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg text-xs font-semibold border border-stone-700 text-stone-300 hover:border-rose-500/50 hover:text-rose-400 transition-all'
      >
        <Truck size={13} />
        {order.tracking?.id ? `Update Tracking (${order.tracking.provider} · ${order.tracking.id})` : 'Update Tracking'}
      </button>

      {/* Return tracking */}
      <button
        onClick={() => setShowReturnTrackingModal(true)}
        className='w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg text-xs font-semibold border border-stone-700 text-stone-300 hover:border-rose-500/50 hover:text-rose-400 transition-all'
      >
        <Truck size={13} />
        {order.return_tracking?.id
          ? `Return Tracking (${order.return_tracking.provider} · ${order.return_tracking.id})`
          : 'Return Tracking'}
      </button>

      {showReturnTrackingModal && (
        <ReturnTrackingModal
          order={order}
          onClose={() => setShowReturnTrackingModal(false)}
          onDone={() => {
            setShowReturnTrackingModal(false)
            onUpdated()
          }}
          setToast={setToast}
        />
      )}

      {/* Invoice */}
      <div className='flex gap-2'>
        <button
          onClick={() => printInvoice(order)}
          className='flex-1 flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg text-xs font-semibold border border-stone-700 text-stone-300 hover:border-rose-500/50 hover:text-rose-400 transition-all'
        >
          <Printer size={13} /> Print Invoice
        </button>
        <button
          onClick={() => printInvoice(order, true)}
          className='flex-1 flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg text-xs font-semibold border border-stone-700 text-stone-300 hover:border-rose-500/50 hover:text-rose-400 transition-all'
        >
          <Printer size={13} /> Print Courier Slip
        </button>
      </div>
    </div>
  )
}

function OrderRow({ order, onUpdated, setToast }) {
  const [expanded, setExpanded] = useState(false)
  const [qcItem, setQcItem] = useState(null)
  const a = order.address || {}
  const qcFailedCount = (order.items || []).filter(
    (i) => i.item_status === 'QC_FAILED',
  ).length

  return (
    <div className='border-t border-stone-800/60'>
      {/* Summary row */}
      <div
        onClick={() => setExpanded((p) => !p)}
        className='flex items-center gap-4 px-5 py-3.5 cursor-pointer hover:bg-stone-900/40 transition-colors'
      >
        <div className='min-w-0 flex-1'>
          <div className='flex items-center gap-2 flex-wrap'>
            <span className='text-sm font-semibold text-stone-100 font-mono'>#{order.id}</span>
            <CopyBtn text={order.id} />
            <StatusBadge status={order.status} />
            {order.payment_method && (
              <span className='text-[10px] font-bold text-sky-300 border border-sky-500/30 bg-sky-500/10 rounded-full px-2 py-0.5'>
                {{ PREPAID: 'FULL-PAID', COD: `${order.paid_online ?? 49}-PAID`, FULL_COD: 'COD' }[order.payment_method] || order.payment_method}
              </span>
            )}
            {!paymentSettled(order) && !NO_COD_DUE_STATUSES.includes(order.status) && (
              <span className={`text-[10px] font-bold rounded-full px-2 py-0.5 border ${order.payment_status === 'FAILED' ? 'text-red-400 border-red-500/30 bg-red-500/10' : 'text-amber-400 border-amber-500/30 bg-amber-500/10'}`}>
                {order.payment_status}
              </span>
            )}
            {needsRefund(order) && (
              <span className='text-[10px] font-bold text-amber-300 border border-amber-500/40 bg-amber-500/15 rounded-full px-2 py-0.5'>
                REFUND_PENDING · {formatINR(cancelRefund(order))}
              </span>
            )}
            {order.tracking?.id && (
              <span className='text-[10px] text-stone-400 border border-stone-700 rounded-full px-2 py-0.5'>
                {order.tracking.provider} · {order.tracking.id}
              </span>
            )}
            {order.return_tracking?.id && (
              <span className='text-[10px] text-stone-400 border border-stone-700 rounded-full px-2 py-0.5'>
                Return: {order.return_tracking.provider} · {order.return_tracking.id}
              </span>
            )}
            {qcFailedCount > 0 && (
              <span className='text-[10px] font-bold text-rose-400 border border-rose-500/30 bg-rose-500/10 rounded-full px-2 py-0.5'>
                QC FAILED × {qcFailedCount}
              </span>
            )}
            {(order.payment_method === 'COD' || order.payment_method === 'FULL_COD') && !NO_COD_DUE_STATUSES.includes(order.status) && (
              <span className={`text-[10px] font-bold border rounded-full px-2 py-0.5 ${order.status === 'DELIVERED' ? 'text-emerald-300 border-emerald-500/40 bg-emerald-500/15' : 'text-amber-300 border-amber-500/40 bg-amber-500/15'}`}>
                {order.status === 'DELIVERED' ? 'Paid on Delivery' : 'To Pay on Delivery'}: {formatINR(order.cod_remaining ?? (order.payment_method === 'COD' ? order.total - (order.paid_online ?? 49) : order.total))}
              </span>
            )}
          </div>
          <p className='text-xs text-stone-500 mt-1 truncate'>
            {order.date} · {a.name || `Customer ${order.customer_id}`} · {itemUnits(order)} item{itemUnits(order) !== 1 ? 's' : ''}
          </p>
        </div>
        <span className='text-sm font-bold text-stone-100 whitespace-nowrap'>{formatINR(order.total)}</span>
        <ChevronDown
          size={16}
          className={`text-stone-500 transition-transform ${expanded ? 'rotate-180' : ''}`}
        />
      </div>

      {/* Expanded */}
      {expanded && (
        <div className='px-5 pb-5 grid grid-cols-1 lg:grid-cols-3 gap-4'>
          {/* Items */}
          <div className='bg-stone-900/40 border border-stone-800 rounded-xl p-3'>
            <p className='text-[10px] font-semibold uppercase tracking-widest text-stone-500 mb-2 flex items-center gap-1.5'>
              <Package size={12} /> Items
            </p>
            <div className='space-y-2'>
              {(order.items || []).map((item) => {
                const failed = item.item_status === 'QC_FAILED'
                const returned = item.item_status === 'RETURN_INITIATED'
                return (
                  <div
                    key={item.id}
                    onClick={() => item.product_id && window.open(`/product/${item.product_id}`, '_blank')}
                    className={`flex items-center gap-3 p-2 rounded-lg border bg-stone-950 ${
                      failed ? 'border-rose-500/40 opacity-80' : returned ? 'border-amber-500/50' : 'border-stone-800'
                    } ${item.product_id ? 'cursor-pointer hover:border-rose-500/40' : ''}`}
                  >
                    {item.image ? (
                      <img
                        src={`${CDN}${item.image}`}
                        alt=''
                        className='w-10 h-12 rounded object-cover border border-stone-800 flex-shrink-0'
                        onError={(e) => (e.target.style.visibility = 'hidden')}
                      />
                    ) : (
                      <div className='w-10 h-12 rounded bg-stone-800 flex-shrink-0' />
                    )}
                    <div className='min-w-0 flex-1'>
                      <p className='text-xs font-semibold text-stone-200 truncate'>{item.name}</p>
                      <p className='text-[11px] text-stone-500'>
                        {item.size ? `Size ${item.size} · ` : ''}Qty {item.quantity} ·{' '}
                        {item.coupon_discount > 0 ? (
                          <>
                            <span className='line-through text-stone-600 mr-1'>{formatINR(item.price)}</span>
                            {formatINR(itemDisplayPrice(item))}
                          </>
                        ) : (
                          formatINR(item.price)
                        )}
                      </p>
                      {failed && (
                        <p className='text-[10px] text-rose-400 mt-0.5'>
                          <b>QC Failed</b>{item.qc_reason ? ` — ${item.qc_reason}` : ''}
                        </p>
                      )}
                      {returned && (
                        <p className='text-[10px] text-amber-400 mt-0.5'>
                          <b>
                            {returnStage(order.status) === 'RETURN_INITIATED' ? 'Returning' : 'Returned'}{' '}
                            {item.return_quantity || item.quantity} of {item.quantity}
                          </b>
                        </p>
                      )}
                    </div>
                    {!failed && !returned && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation()
                          setQcItem(item)
                        }}
                        className='flex-shrink-0 px-2 py-1 rounded-md text-[10px] font-bold border border-stone-700 text-stone-400 hover:border-rose-500/60 hover:text-rose-400 transition-colors'
                        title='Cancel this item with a reason (QC Failed)'
                      >
                        QC FAIL
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
          </div>

          {/* Address + payment */}
          <div className='bg-stone-900/40 border border-stone-800 rounded-xl p-3 space-y-4'>
            <div>
              <p className='text-[10px] font-semibold uppercase tracking-widest text-stone-500 mb-2 flex items-center gap-1.5'>
                <MapPin size={12} /> Delivery Address
              </p>
              <p className='text-sm font-semibold text-stone-200'>{a.name}</p>
              <p className='text-xs text-stone-400 leading-relaxed'>
                {addressLines(a).map((line) => (
                  <span key={line}>{line}<br /></span>
                ))}
              </p>
              {a.phone && (
                <div className='flex items-center gap-3 mt-2'>
                  <a
                    href={`tel:${a.phone}`}
                    className='flex items-center gap-1 text-xs text-stone-300 hover:text-rose-400'
                  >
                    <Phone size={11} /> {a.phone}
                  </a>
                  <a
                    href={`https://wa.me/91${String(a.phone).replace(/\D/g, '').slice(-10)}`}
                    target='_blank'
                    rel='noreferrer'
                    className='flex items-center gap-1 text-xs text-emerald-400 hover:text-emerald-300'
                  >
                    <MessageCircle size={11} /> WhatsApp
                  </a>
                </div>
              )}
            </div>
            <div>
              <p className='text-[10px] font-semibold uppercase tracking-widest text-stone-500 mb-2 flex items-center gap-1.5'>
                <CreditCard size={12} /> Payment
              </p>
              <details className='group mb-1'>
              <summary className='list-none [&::-webkit-details-marker]:hidden cursor-pointer text-xs text-stone-500 hover:text-stone-300 flex items-center gap-1'>
                <ChevronRight size={12} className='transition-transform group-open:rotate-90' /> Mode &amp; status
              </summary>
              <p className='text-xs text-stone-300 mb-1 mt-1'>
                Mode: <b className={order.payment_method === 'PREPAID' && paymentSettled(order) ? 'text-emerald-400' : 'text-amber-400'}>
                  {PAYMENT_MODE_LABEL[order.payment_method] || order.payment_method || '—'}
                </b>
                {order.payment_method === 'COD' && (
                  <span className='text-stone-500'> · advance {formatINR(order.paid_online ?? 49)}</span>
                )}
              </p>
              <p className='text-xs text-stone-400 mt-1'>
                Status: <b className={paymentLabel(order) === 'PAID' ? 'text-emerald-400' : paymentLabel(order) === 'FAILED' ? 'text-red-400' : 'text-amber-400'}>{paymentLabel(order)}</b>
                {' · '}ETA: {order.estimated_delivery || '—'}
                {' · '}
                <button onClick={() => document.getElementById(`pay-ids-${order.id}`)?.togglePopover()} className='underline text-stone-500 hover:text-stone-300'>
                  Razorpay IDs
                </button>
              </p>
              <div
                popover='auto'
                id={`pay-ids-${order.id}`}
                className='m-auto bg-stone-900 border border-stone-700 rounded-xl p-4 text-xs text-stone-300 font-mono leading-relaxed'
              >
                Razorpay: {order.razorpay_order_id || '—'} <CopyBtn text={order.razorpay_order_id || ''} /><br />
                Payment: {order.payment_id || '—'} <CopyBtn text={order.payment_id || ''} />
              </div>
              </details>
              <PriceBreakdown order={order} />
            </div>
            {returnStage(order.status) && (() => {
              const returnable = (order.items || []).filter((i) => i.item_status !== 'QC_FAILED')
              const back = returnable.filter((i) => i.item_status === 'RETURN_INITIATED')
              return (
                <div>
                  <p className='text-[10px] font-semibold uppercase tracking-widest text-stone-500 mb-2 flex items-center gap-1.5'>
                    <RotateCcw size={12} /> {order.return_partial ? 'Partial Return' : 'Full Return'}
                  </p>
                  <p className='text-xs text-amber-400 mb-1'>
                    {back.reduce((s, i) => s + (i.return_quantity || i.quantity || 1), 0)} of {returnable.reduce((s, i) => s + (i.quantity || 1), 0)} units{' '}
                    {returnStage(order.status) === 'RETURN_INITIATED' ? 'coming back' : 'returned'} across {back.length} item{back.length > 1 ? 's' : ''}
                    {order.return_refund > 0 && (() => {
                      // Coupon/deal discount on the returned units only (line coupon_discount pro-rated per unit).
                      const offer = Math.round(back.reduce((s, i) => s + (i.coupon_discount || 0) / (i.quantity || 1) * (i.return_quantity || i.quantity || 1), 0))
                      return (
                        <> · Refund due <b className='text-emerald-400'>{formatINR(order.return_refund)}</b>
                          {offer > 0 && <> (offer adjusted −{formatINR(offer)})</>}</>
                      )
                    })()}
                  </p>
                  {back.map((i) => (
                    <p key={i.id} className='text-[11px] text-stone-400 truncate'>
                      · {i.name} (Qty {i.return_quantity || i.quantity}{i.return_quantity && i.return_quantity !== i.quantity ? ` of ${i.quantity}` : ''})
                    </p>
                  ))}
                </div>
              )
            })()}
            {order.return_reason && (
              <div>
                <p className='text-[10px] font-semibold uppercase tracking-widest text-stone-500 mb-2 flex items-center gap-1.5'>
                  <AlertTriangle size={12} /> Return Reason
                </p>
                <p className='text-xs text-rose-400 leading-relaxed'>
                  {order.return_reason}
                  {order.return_details ? ` — ${order.return_details}` : ''}
                </p>
              </div>
            )}
            {order.cancel_reason && (
              <div>
                <p className='text-[10px] font-semibold uppercase tracking-widest text-stone-500 mb-2 flex items-center gap-1.5'>
                  <AlertTriangle size={12} /> Cancellation Reason
                </p>
                <p className='text-xs text-rose-400 leading-relaxed'>{order.cancel_reason}</p>
              </div>
            )}
          </div>

          {/* Actions */}
          <div className='bg-stone-900/40 border border-stone-800 rounded-xl p-3'>
            <p className='text-[10px] font-semibold uppercase tracking-widest text-stone-500 mb-3 flex items-center gap-1.5'>
              <IndianRupee size={12} /> Manage Order
            </p>
            <OrderActions order={order} onUpdated={onUpdated} setToast={setToast} />
          </div>
        </div>
      )}

      {qcItem && (
        <QCFailModal
          order={order}
          item={qcItem}
          onClose={() => setQcItem(null)}
          onDone={() => {
            setQcItem(null)
            onUpdated()
          }}
          setToast={setToast}
        />
      )}
    </div>
  )
}

// ─── Main page ────────────────────────────────────────────────────────────────

export default function AdminOrders() {
  const [allOrders, setAllOrders] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [toast, setToast] = useState('')

  const [search, setSearch] = useState(savedFilters.search ?? '')
  const [statusFilter, setStatusFilter] = useState(savedFilters.statusFilter ?? []) // [] = all
  const [paymentFilter, setPaymentFilter] = useState(savedFilters.paymentFilter ?? 'ALL')
  const [dateFilter, setDateFilter] = useState(savedFilters.dateFilter ?? 'ALL') // ALL | TODAY | YESTERDAY | DATE
  const [pickedDate, setPickedDate] = useState(savedFilters.pickedDate ?? '') // YYYY-MM-DD
  const [sortDir, setSortDir] = useState(savedFilters.sortDir ?? 'desc')
  const [page, setPage] = useState(1)
  const [tab, setTab] = useState(savedFilters.tab ?? 'active')

  useEffect(() => {
    try {
      localStorage.setItem(FILTERS_KEY, JSON.stringify({ search, statusFilter, paymentFilter, dateFilter, pickedDate, sortDir, tab }))
    } catch { /* storage blocked — filters just won't persist */ }
  }, [search, statusFilter, paymentFilter, dateFilter, pickedDate, sortDir, tab])

  const fetchOrders = async () => {
    setLoading(true)
    setError('')
    try {
      // ponytail: token is in-memory only and refreshed async on app load —
      // wait for it so the first fetch after a hard reload isn't sent unauthenticated
      if (!useAuthStore.getState().token) await useAuthStore.getState().refreshToken()
      const res = await fetch(`${ORDERS_API_BASE}/admin/orders-full`, { headers: authHeaders() })
      if (!res.ok) throw new Error(`Error ${res.status}`)
      const json = await res.json()
      setAllOrders(json.orders || [])
    } catch {
      setError('Failed to load orders. Please try again.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    fetchOrders()
  }, [])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(''), 2500)
    return () => clearTimeout(t)
  }, [toast])

  const filtered = useMemo(() => {
    let list = allOrders.filter((o) => (tab === 'archived' ? isArchived(o) : !isArchived(o)))

    if (statusFilter.length) {
      list = list.filter((o) =>
        statusFilter.includes(o.status) ||
        (statusFilter.includes('QC_FAILED') && (o.items || []).some((i) => i.item_status === 'QC_FAILED')),
      )
    }
    const day = dateFilter === 'TODAY' ? istDay(0)
      : dateFilter === 'YESTERDAY' ? istDay(-1)
      : dateFilter === 'DATE' && pickedDate ? pickedDate.replaceAll('-', '')
      : ''
    if (day) list = list.filter((o) => (o.created_at || '').startsWith(day))
    if (paymentFilter !== 'ALL') {
      list = list.filter((o) => o.payment_status === paymentFilter)
    }
    if (search.trim()) {
      const q = search.toLowerCase()
      list = list.filter(
        (o) =>
          String(o.id).includes(q) ||
          (o.address?.name || '').toLowerCase().includes(q) ||
          (o.address?.phone || '').includes(q) ||
          (o.tracking?.id || '').toLowerCase().includes(q) ||
          (o.items || []).some((i) => (i.name || '').toLowerCase().includes(q)),
      )
    }

    // created_at is yyyymmddhhmmssmmm — lexically sortable
    list.sort((x, y) =>
      sortDir === 'desc'
        ? (y.created_at || '').localeCompare(x.created_at || '')
        : (x.created_at || '').localeCompare(y.created_at || ''),
    )

    return list
  }, [allOrders, tab, statusFilter, paymentFilter, dateFilter, pickedDate, search, sortDir])

  const totalPages = Math.max(1, Math.ceil(filtered.length / PER_PAGE))
  const safePage = Math.min(page, totalPages)
  const pageSlice = filtered.slice((safePage - 1) * PER_PAGE, safePage * PER_PAGE)

  useEffect(() => {
    setPage(1)
  }, [search, statusFilter, paymentFilter, dateFilter, pickedDate, tab])

  const archivedCount = useMemo(() => allOrders.filter(isArchived).length, [allOrders])

  const stats = useMemo(() => {
    const paid = allOrders.filter((o) => o.payment_status === 'PAID')
    return {
      total: allOrders.length,
      // COD's payment_status flips to PAID once the ₹49 advance clears — only that
      // advance is actually collected, cod_remaining is still cash due on delivery.
      revenue: paid.reduce((s, o) => s + (o.payment_method === 'COD' ? (o.paid_online || 0) : (o.total || 0)), 0),
      toShip: allOrders.filter((o) => ['PLACED', 'CONFIRMED'].includes(o.status)).length,
      inTransit: allOrders.filter((o) => ['SHIPPED', 'OUT'].includes(o.status)).length,
      delivered: allOrders.filter((o) => o.status === 'DELIVERED').length,
      cancelled: allOrders.filter((o) => ['CANCELLED', 'RETURNED', 'PARTIAL_RETURNED'].includes(o.status)).length,
    }
  }, [allOrders])

  return (
    <div
      className='min-h-screen bg-stone-950 text-stone-100'
      style={{ fontFamily: "'DM Sans', sans-serif" }}
    >
      <link
        href='https://fonts.googleapis.com/css2?family=DM+Sans:wght@300;400;500;600;700&family=Playfair+Display:wght@600;700&display=swap'
        rel='stylesheet'
      />

      {/* Top bar */}
      <AdminNav>
        <button
          onClick={fetchOrders}
          disabled={loading}
          className='flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold border border-stone-700 text-stone-300 hover:border-stone-500 hover:text-stone-100 disabled:opacity-50 transition-colors'
        >
          {loading ? <Loader2 size={14} className='animate-spin' /> : <RefreshCw size={14} />}
          Refresh
        </button>
      </AdminNav>

      <div className='max-w-7xl mx-auto px-6 py-8 space-y-6'>
        {/* Stats */}
        <div className='grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4'>
          {[
            { label: 'Total Orders', val: stats.total, color: 'text-stone-100' },
            { label: 'Revenue (Paid)', val: formatINR(stats.revenue), color: 'text-stone-100' },
            { label: 'To Ship', val: stats.toShip, color: 'text-violet-400' },
            { label: 'In Transit', val: stats.inTransit, color: 'text-amber-400' },
            { label: 'Delivered', val: stats.delivered, color: 'text-emerald-400' },
            { label: 'Cancelled', val: stats.cancelled, color: 'text-rose-400' },
          ].map(({ label, val, color }) => (
            <div key={label} className='bg-stone-900 border border-stone-800 rounded-2xl p-4'>
              <p className='text-[10px] font-semibold uppercase tracking-widest text-stone-500 mb-1'>
                {label}
              </p>
              <p className={`text-xl font-bold ${color}`}>{val}</p>
            </div>
          ))}
        </div>

        {/* Tabs */}
        <div className='flex gap-2'>
          {[
            { key: 'active', label: 'Active', count: stats.total - archivedCount },
            { key: 'archived', label: 'Archived', count: archivedCount },
          ].map(({ key, label, count }) => (
            <button
              key={key}
              onClick={() => setTab(key)}
              className={`px-4 py-2 rounded-xl text-sm font-semibold border transition-colors ${
                tab === key
                  ? 'border-rose-500 text-rose-400 bg-rose-500/10'
                  : 'border-stone-700 text-stone-400 hover:border-stone-500'
              }`}
            >
              {label} <span className='text-xs opacity-70'>({count})</span>
            </button>
          ))}
        </div>

        {/* Orders card */}
        <div className='bg-stone-950 border border-stone-800 rounded-2xl overflow-hidden'>
          {/* Toolbar */}
          <div className='flex flex-wrap items-center gap-3 px-5 py-4 border-b border-stone-800 bg-stone-900/40'>
            <div className='relative flex-1 min-w-[200px]'>
              <Search
                size={14}
                className='absolute left-3 top-1/2 -translate-y-1/2 text-stone-500 pointer-events-none'
              />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder='Search order ID, customer, phone, product, AWB…'
                className='w-full pl-9 pr-4 py-2.5 bg-stone-900 border border-stone-700 rounded-xl text-sm text-stone-100 placeholder-stone-600 focus:outline-none focus:border-rose-500 transition-colors'
              />
            </div>
            <details className='relative'>
              <summary className='list-none cursor-pointer px-3 py-2.5 bg-stone-900 border border-stone-700 rounded-xl text-sm text-stone-300'>
                {statusFilter.length ? `Status (${statusFilter.length})` : 'All statuses'} ▾
              </summary>
              <div className='absolute z-20 mt-1 w-60 max-h-80 overflow-y-auto bg-stone-900 border border-stone-700 rounded-xl p-2 shadow-2xl'>
                <button
                  onClick={() => setStatusFilter([])}
                  className='w-full text-left px-2 py-1.5 text-xs text-rose-400 hover:bg-stone-800 rounded'
                >
                  Clear (all statuses)
                </button>
                {[...STATUSES, 'QC_FAILED'].map((st) => (
                  <label key={st} className='flex items-center gap-2 px-2 py-1.5 text-xs text-stone-300 hover:bg-stone-800 rounded cursor-pointer'>
                    <input
                      type='checkbox'
                      checked={statusFilter.includes(st)}
                      onChange={(e) =>
                        setStatusFilter((f) => (e.target.checked ? [...f, st] : f.filter((x) => x !== st)))
                      }
                      className='accent-rose-500'
                    />
                    {st === 'QC_FAILED' ? 'QC FAILED (items)' : st}
                  </label>
                ))}
              </div>
            </details>
            <select
              value={paymentFilter}
              onChange={(e) => setPaymentFilter(e.target.value)}
              className='px-3 py-2.5 bg-stone-900 border border-stone-700 rounded-xl text-sm text-stone-300 focus:outline-none focus:border-rose-500'
            >
              <option value='ALL'>All payments</option>
              <option value='PAID'>Paid</option>
              <option value='PENDING'>Pending</option>
            </select>
            <select
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value)}
              className='px-3 py-2.5 bg-stone-900 border border-stone-700 rounded-xl text-sm text-stone-300 focus:outline-none focus:border-rose-500'
            >
              <option value='ALL'>All dates</option>
              <option value='TODAY'>Today</option>
              <option value='YESTERDAY'>Previous Day</option>
              <option value='DATE'>Select date…</option>
            </select>
            {dateFilter === 'DATE' && (
              <input
                type='date'
                value={pickedDate}
                onChange={(e) => setPickedDate(e.target.value)}
                className='px-3 py-2 bg-stone-900 border border-stone-700 rounded-xl text-sm text-stone-300 focus:outline-none focus:border-rose-500 [color-scheme:dark]'
              />
            )}
            <button
              onClick={() => setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'))}
              className='px-3 py-2.5 rounded-xl text-sm border border-stone-700 text-stone-300 hover:border-stone-500 transition-colors'
              title='Sort by date'
            >
              Date {sortDir === 'desc' ? '↓' : '↑'}
            </button>
            <span className='text-xs text-stone-500 ml-auto'>{filtered.length} orders</span>
          </div>

          {/* List */}
          {loading ? (
            <div className='flex items-center justify-center gap-3 py-20 text-stone-500'>
              <Loader2 size={18} className='animate-spin' /> Loading orders…
            </div>
          ) : error ? (
            <div className='flex flex-col items-center justify-center gap-3 py-20 text-stone-500'>
              <AlertTriangle size={24} className='text-rose-400' />
              <p className='text-sm'>{error}</p>
              <button
                onClick={fetchOrders}
                className='px-4 py-2 rounded-xl text-sm border border-stone-700 text-stone-300 hover:border-stone-500 transition-colors'
              >
                Retry
              </button>
            </div>
          ) : pageSlice.length === 0 ? (
            <div className='flex flex-col items-center justify-center gap-3 py-20 text-stone-500'>
              <Package size={28} className='opacity-40' />
              <p className='text-sm'>No orders found</p>
            </div>
          ) : (
            pageSlice.map((order) => (
              <OrderRow
                key={order.id}
                order={order}
                onUpdated={fetchOrders}
                setToast={setToast}
              />
            ))
          )}

          {/* Pagination */}
          {!loading && !error && filtered.length > PER_PAGE && (
            <div className='flex items-center justify-between gap-3 px-5 py-4 border-t border-stone-800 bg-stone-900/30'>
              <p className='text-xs text-stone-500'>
                Showing {(safePage - 1) * PER_PAGE + 1}–{Math.min(safePage * PER_PAGE, filtered.length)} of {filtered.length}
              </p>
              <div className='flex items-center gap-1.5'>
                <button
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={safePage === 1}
                  className='p-1.5 rounded-lg border border-stone-700 text-stone-400 hover:border-stone-500 disabled:opacity-30 transition-colors'
                >
                  <ChevronLeft size={14} />
                </button>
                <span className='text-xs text-stone-400 px-2'>
                  {safePage} / {totalPages}
                </span>
                <button
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  disabled={safePage === totalPages}
                  className='p-1.5 rounded-lg border border-stone-700 text-stone-400 hover:border-stone-500 disabled:opacity-30 transition-colors'
                >
                  <ChevronRight size={14} />
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Toast */}
      {toast && (
        <div className='fixed bottom-6 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 px-4 py-2.5 bg-stone-800 border border-stone-700 rounded-xl text-sm text-stone-100 shadow-2xl'>
          <Check size={14} className='text-emerald-400' /> {toast}
        </div>
      )}
    </div>
  )
}
