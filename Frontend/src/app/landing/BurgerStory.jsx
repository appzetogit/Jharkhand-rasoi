import { useEffect, useRef, useState } from 'react'
import { clamp, lerp, seg, smooth, easeOut, easeInOut } from './timeline'
import { OrderButton, PlayButton } from './Buttons'
import chicken from './assets/chicken-65.webp'
import burgerStill from './assets/burger.webp'
import biryani from './assets/biryani.webp'
import manchurian from './assets/manchurian.webp'
import paneer from './assets/paneer.webp'
import kulcha from './assets/kulcha.webp'

// Labels for the opened burger. y = height of the layer in burger units.
const LABELS = [
  { text: 'Toasted bun', y: 3.25, edge: 1.02 },
  { text: 'House sauce', y: 2.56, edge: 0.98 },
  { text: 'Fresh lettuce', y: 2.12, edge: 1.2 },
  { text: 'Double patty', y: 1.28, edge: 1.12 },
  { text: 'Pickles', y: 0.64, edge: 1.05 },
]

// Left to right. The burger from the film lands on the empty plinth.
const LINEUP = [
  { name: 'Chicken 65', image: chicken, height: 27 },
  { name: 'Biryani', image: biryani, height: 37 },
  { name: 'Burger', burger: true, height: 17 },
  { name: 'Paneer', image: paneer, height: 41 },
  { name: 'Manchurian', image: manchurian, height: 24 },
  { name: 'Kulcha', image: kulcha, height: 34 },
]

const DASHES = [0, 0.45, 1]

const show = (el, opacity, y = 0) => {
  if (!el) return
  el.style.opacity = opacity
  el.style.visibility = opacity <= 0.001 ? 'hidden' : 'visible'
  el.style.transform = y ? `translate3d(0, ${y}px, 0)` : ''
}

export default function BurgerStory({ playStoreUrl }) {
  const story = useRef(null)
  const stage = useRef(null)
  const canvas = useRef(null)
  const ui = useRef({})
  const [failed, setFailed] = useState(false)
  const set = (name) => (el) => { ui.current[name] = el }

  useEffect(() => {
    const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)')
    let burger = null, stopped = false, raf = 0
    let s = null, last = performance.now(), introTime = 0, introDone = motionQuery.matches
    let slow = 0, ratioCap = 2

    const size = () => ({ W: stage.current.clientWidth, H: stage.current.clientHeight })

    // Where the burger stands (base centre) and how large it is, for each scene
    const frameAt = (p, W, H) => {
      const phone = W <= 820
      const u = Math.min(W / 1440, H / 810)
      const hero = phone
        ? { x: W / 2, y: H * 0.665, unit: Math.min(W * 0.29, H * 0.145) }
        : { x: W / 2, y: H / 2 + 205 * u, unit: 172 * u }
      const build = phone
        ? { x: W * 0.35, y: H * 0.88, unit: Math.min(W * 0.25, H * 0.165) }
        : { x: W / 2 - 40 * u, y: H / 2 + 350 * u, unit: 143 * u }
      const k = easeInOut(seg(p, 0.02, 0.14))
      const frame = { x: lerp(hero.x, build.x, k), y: lerp(hero.y, build.y, k), unit: lerp(hero.unit, build.unit, k) }

      // Back to the centre while the sauce pours
      const c = easeInOut(seg(p, 0.56, 0.66))
      const closeUp = phone
        ? { x: W / 2, y: H * 0.7, unit: Math.min(W * 0.34, H * 0.2) }
        : { x: W / 2, y: H / 2 + 255 * u, unit: 225 * u }
      for (const key of ['x', 'y', 'unit']) frame[key] = lerp(frame[key], closeUp[key], c)

      const land = easeInOut(seg(p, 0.79, 0.89))
      const slot = ui.current.slot
      if (land > 0 && slot) {
        const box = slot.getBoundingClientRect(), base = stage.current.getBoundingClientRect()
        frame.x = lerp(frame.x, box.left - base.left + box.width / 2, land)
        frame.y = lerp(frame.y, box.bottom - base.top, land)
        frame.unit = lerp(frame.unit, box.width / 2.5, land)
      }
      return { frame, build, phone, u }
    }

    const paintUi = (p, W, H) => {
      const el = ui.current
      const { frame, build, phone, u } = frameAt(p, W, H)
      if (el.still) {
        // The picture is 2.6 burger units wide, with its base 0.17 units above the bottom edge
        el.still.style.width = `${2.6 * frame.unit}px`
        el.still.style.left = `${frame.x - 1.3 * frame.unit}px`
        el.still.style.bottom = `${H - frame.y - 0.17 * frame.unit}px`
      }
      const heroOut = 1 - smooth(seg(p, 0.02, 0.085)), drift = -seg(p, 0, 0.1) * 60 * (phone ? 1 : u)
      show(el.heroLeft, heroOut, drift)
      show(el.heroRight, heroOut, drift)

      const titleOut = seg(p, 0.6, 0.7)
      show(el.build, smooth(seg(p, 0.06, 0.12)) * (1 - smooth(titleOut)),
        26 * (1 - easeOut(seg(p, 0.06, 0.13))) - easeInOut(titleOut) * 0.28 * H)

      LABELS.forEach((label, i) => {
        const row = el[`label${i}`]
        if (!row) return
        const enter = seg(p, 0.375 + 0.012 * i, 0.415 + 0.012 * i)
        // The still picture never opens up, so it has no layers to label
        show(row, el.still ? 0 : smooth(enter) * (1 - smooth(seg(p, 0.55, 0.58))))
        const x = build.x + (label.edge + 0.06) * build.unit
        const textX = phone ? build.x + 1.34 * build.unit : W / 2 + 240 * u
        row.style.left = `${x}px`
        row.style.top = `${build.y - label.y * build.unit * 0.985}px`
        row.firstChild.style.width = `${Math.max(6, textX - x)}px`
        row.firstChild.style.transform = `scaleX(${lerp(0.2, 1, easeOut(enter))})`
      })

      show(el.dashes, 1 - smooth(seg(p, 0.7, 0.78)))
      ;[0, 1, 2].forEach((i) => {
        const active = i === (p < 0.08 ? 0 : p < 0.8 ? 1 : 2)
        el[`dash${i}`]?.classList.toggle('is-active', active)
      })

      show(el.lineup, smooth(seg(p, 0.795, 0.87)))
      const finale = seg(p, 0.83, 0.9)
      show(el.finale, smooth(finale), 30 * (1 - easeOut(finale)))
      LINEUP.forEach((_, i) => {
        const t = seg(p, 0.85 + 0.01 * i, 0.91 + 0.01 * i)
        show(el[`tag${i}`], smooth(t), 10 * (1 - easeOut(t)))
      })
    }

    const tick = (now) => {
      raf = requestAnimationFrame(tick)
      const elapsed = now - last
      const dt = Math.min(100, elapsed)
      last = now
      const box = story.current.getBoundingClientRect()
      const { W, H } = size()
      const goal = clamp(-box.top / Math.max(1, box.height - H))
      const calm = motionQuery.matches
      s = s === null || calm ? goal : s + (goal - s) * (1 - Math.exp(-dt / 120))
      if (Math.abs(goal - s) < 0.00005) s = goal
      if (box.bottom < 0) return // the story is off screen

      paintUi(s, W, H)
      if (!burger) return

      if (s > 0.002) introDone = true
      // Counts drawn frames only, so a slow first frame cannot skip the drop
      const intro = introDone ? 1 : clamp(introTime / burger.introSeconds)
      introTime += Math.min(elapsed, 50) / 1000
      if (intro === 1) introDone = true

      // Slow graphics: give up some sharpness to keep the scroll smooth
      if (elapsed > 30 && elapsed < 400) slow++
      else slow = Math.max(0, slow - 1)
      if (slow > 40 && ratioCap > 1) { ratioCap = Math.max(1, ratioCap - 0.5); slow = 0 }

      burger.resize(W, H, Math.min(window.devicePixelRatio || 1, ratioCap))
      burger.render({ s, intro, time: calm ? 0 : now / 1000, frame: frameAt(s, W, H).frame, still: calm })
    }
    raf = requestAnimationFrame(tick)

    import('./burgerScene')
      .then(({ createBurgerScene, INTRO_SECONDS }) => {
        if (stopped) return
        // A canvas keeps its WebGL context for life, so every mount gets a fresh one
        const surface = document.createElement('canvas')
        surface.addEventListener('webglcontextlost', () => {
          if (stopped) return
          burger = null
          canvas.current?.replaceChildren()
          setFailed(true)
        })
        const scene = createBurgerScene(surface, { small: window.innerWidth <= 820 })
        canvas.current.replaceChildren(surface)
        burger = { ...scene, introSeconds: INTRO_SECONDS }
      })
      .catch((error) => {
        console.warn('3D burger unavailable, showing the still picture', error)
        if (!stopped) setFailed(true)
      })

    return () => {
      stopped = true
      cancelAnimationFrame(raf)
      burger?.dispose()
    }
  }, [])

  const goTo = (p) => {
    const el = story.current
    const top = el.getBoundingClientRect().top + window.scrollY
    window.scrollTo({ top: top + p * (el.offsetHeight - stage.current.clientHeight), behavior: 'smooth' })
  }

  return (
    <section className="jr-story" ref={story} aria-label="Jharkhand Rasoi">
      <div className="jr-stage" ref={stage}>
        <div className="jr-glow" />

        <div className="jr-lineup" ref={set('lineup')}>
          {LINEUP.map((dish, i) => (
            <div key={dish.name} className={`jr-plinth${dish.burger ? ' is-burger' : ''}`}>
              <div className="jr-tag" ref={set(`tag${i}`)}>{dish.name}<i /></div>
              {dish.burger
                ? <div className="jr-slot" ref={set('slot')} />
                : <img src={dish.image} alt={dish.name} className="jr-dish" width="480" height="480" />}
              <div className="jr-stone" style={{ '--h': dish.height }} />
            </div>
          ))}
        </div>

        <div className="jr-canvas" ref={canvas} aria-hidden="true" />
        {failed && <img className="jr-still" ref={set('still')} src={burgerStill} alt="Cheeseburger" />}

        <div className="jr-hero-left" ref={set('heroLeft')}>
          <p className="jr-eyebrow jr-reveal">Food delivery, Jharkhand style</p>
          <h1 className="jr-reveal">Good food,<br />stacked and<br />on its way.</h1>
          <div className="jr-actions jr-reveal">
            <OrderButton href={playStoreUrl} />
            <PlayButton href={playStoreUrl} />
          </div>
        </div>

        <div className="jr-hero-right" ref={set('heroRight')}>
          <h2 className="jr-reveal">Hot to<br />your door.</h2>
          <p className="jr-body jr-reveal">Burgers, biryani, curries and more from restaurants near you, brought straight to your doorstep.</p>
          <div className="jr-actions jr-phone-only jr-reveal">
            <OrderButton href={playStoreUrl} />
            <PlayButton href={playStoreUrl} />
          </div>
        </div>

        <div className="jr-build" ref={set('build')}>
          <p className="jr-eyebrow">The build</p>
          <h2>Flavour in every layer.</h2>
        </div>
        {LABELS.map((label, i) => (
          <div key={label.text} className="jr-label" ref={set(`label${i}`)}><i />{label.text}</div>
        ))}

        <div className="jr-finale" ref={set('finale')}>
          <h2>A dish for<br />every craving.</h2>
          <p className="jr-italic">What are you having tonight?</p>
          <div className="jr-actions">
            <OrderButton href={playStoreUrl} />
            <PlayButton href={playStoreUrl} />
          </div>
        </div>

        <div className="jr-dashes" ref={set('dashes')}>
          {DASHES.map((p, i) => (
            <button key={p} type="button" ref={set(`dash${i}`)} onClick={() => goTo(p)} aria-label={`Go to scene ${i + 1}`}><i /></button>
          ))}
        </div>
      </div>
    </section>
  )
}
