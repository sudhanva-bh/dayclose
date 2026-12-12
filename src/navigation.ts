import { useLocation } from 'react-router-dom'

export function withReturn(destination: string, origin: string) {
  const query = new URLSearchParams({ from: origin })
  return `${destination}${destination.includes('?') ? '&' : '?'}${query}`
}

export function useReturnLink(destination: string) {
  const { pathname, search, hash } = useLocation()
  return withReturn(destination, pathname + search + hash)
}

export function returnDestination(search: string) {
  const origin = new URLSearchParams(search).get('from')
  if (!origin || !/^\/(?:groups|profile|challenges)?(?:[?#]|$)/.test(origin)) return undefined
  const path = origin.split(/[?#]/, 1)[0]
  return { to: origin, label: path === '/groups' ? 'Groups' : path === '/profile' ? 'your profile' : path === '/challenges' ? 'Challenges' : 'Today' }
}
