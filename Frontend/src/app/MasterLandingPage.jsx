import { useEffect, useState } from 'react'
import api from '@food/api'
import logo from '@/assets/brandlogo.png'
import BurgerStory from './landing/BurgerStory'
import { OrderButton, PlayButton } from './landing/Buttons'
import './landing/landing.css'

const PLAY_STORE_URL = 'https://play.google.com/store/apps/details?id=com.jharkhandrasoi.user'

// The backend still hands out the app's old listing by default, and that page no longer exists
const resolvePlayStoreUrl = (saved) => (saved && !saved.includes('com.indian.Tuggo') ? saved : PLAY_STORE_URL)

// Placeholder figures the backend sends until an admin enters real ones
const PLACEHOLDER_STATS = ['3,00,000+', '800+', '3 billion+']
const STATS = [['restaurants', 'restaurants'], ['cities', 'cities'], ['orders', 'orders delivered']]

const FEATURES = [
  ['Lightning fast delivery', 'Superfast delivery, so your food arrives fresh and on time.'],
  ['Live order tracking', 'Know where your order is, from the restaurant to your doorstep.'],
  ['No minimum order', 'Order for yourself or for the group, with no restriction on order value.'],
  ['Discounts and offers', 'Offers, discounts and coupons, exclusively on the app.'],
  ['Jharkhand Rasoi Gold', 'Free delivery and extra discounts on every order with premium membership.'],
  ['Safety and hygiene', 'Best in class safety standards with regular temperature checks.'],
]

export default function MasterLandingPage() {
  const [settings, setSettings] = useState(null)
  const [pastStory, setPastStory] = useState(false)

  useEffect(() => {
    api.get('/food/landing/settings/public')
      .then((res) => { if (res.data?.success) setSettings(res.data.data) })
      .catch((err) => console.error('Failed to load landing settings', err))
  }, [])

  // Give the nav a background once it sits over normal text
  useEffect(() => {
    const target = document.getElementById('app')
    const onScroll = () => setPastStory(target.getBoundingClientRect().top <= 80)
    onScroll()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])

  const playStoreUrl = resolvePlayStoreUrl(settings?.appLinks?.playStore)
  const stats = STATS
    .map(([key, label]) => ({ label, value: settings?.stats?.[key] }))
    .filter(({ value }) => value && !PLACEHOLDER_STATS.includes(value))

  return (
    <div className="jr">
      <header className={`jr-nav${pastStory ? ' is-solid' : ''}`}>
        <div className="jr-nav-left">
          <img src={logo} alt="" className="jr-logo" />
        </div>
        <a href="#top" className="jr-wordmark" onClick={(e) => { e.preventDefault(); window.scrollTo({ top: 0, behavior: 'smooth' }) }}>Jharkhand Rasoi</a>
        <div className="jr-nav-right">
          <PlayButton href={playStoreUrl} compact />
          <OrderButton href={playStoreUrl} compact />
        </div>
      </header>

      <main id="top">
        <BurgerStory playStoreUrl={playStoreUrl} />

        <section id="app" className="jr-app">
          <div className="jr-app-head">
            <h2>Made for the way you eat.</h2>
            <p className="jr-body">Everything between feeling hungry and opening the door, handled in one app.</p>
            {stats.length > 0 && (
              <dl className="jr-stats">
                {stats.map(({ label, value }) => <div key={label}><dd>{value}</dd><dt>{label}</dt></div>)}
              </dl>
            )}
          </div>
          <ul className="jr-features">
            {FEATURES.map(([title, text]) => <li key={title}><h3>{title}</h3><p>{text}</p></li>)}
          </ul>
        </section>

        <section id="download" className="jr-download">
          <h2>Take the Rasoi<br />with you.</h2>
          <div>
            <p>Order in a few taps and follow your food all the way home with the Jharkhand Rasoi app.</p>
            <div className="jr-actions">
              <PlayButton href={playStoreUrl} />
            </div>
          </div>
        </section>
      </main>

      <footer className="jr-footer">
        <div className="jr-footer-top">
          <p className="jr-footer-brand">Jharkhand Rasoi</p>
        </div>
        <div className="jr-footer-bottom">
          <p>{settings?.copyrightText || '© 2026 Jharkhand Rasoi™ Ltd. All rights reserved.'}</p>
        </div>
        <p className="jr-legal">By continuing past this page, you agree to our Terms of Service, Cookie Policy, Privacy Policy and Content Policies. All trademarks are properties of their respective owners.</p>
      </footer>
    </div>
  )
}
