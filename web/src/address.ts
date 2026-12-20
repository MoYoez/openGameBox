// Address fields can contain a URL, a bare host or an unfinished edit.
export function loopback(address = '') {
  const value = address.trim()
  const host = URL.parse(/^https?:\/\//i.test(value) ? value : `http://${value}`)?.hostname
  return host === 'localhost' || host === '[::1]' || value === '::1' || /^127(?:\.\d+){3}$/.test(host ?? '')
}

export const localLinkHint = '这是本地地址，只能在运行创作室的设备上打开。'

export function shareHint(address: string) {
  if (loopback(address)) return localLinkHint + '要分享给别人，请开启公开链接或填写对方能访问的地址。'
  const url = URL.parse(address)
  if (!url || !['http:', 'https:'].includes(url.protocol)) return '请填写以 http:// 或 https:// 开头的完整地址。'
  const ip = /^\d+\.\d+\.\d+\.\d+$/.test(url.hostname) || url.hostname.startsWith('[')
  if (ip || url.protocol === 'http:') return '这个地址是 http 或纯 IP，外网的人可能打不开，部分浏览器还会拦截。推荐开启公开链接（隧道映射）或给服务器配域名和 HTTPS，也可以把游戏发布到托管服务；适合哪种托管要看游戏类型，可以在对话里输入 /publish 让 AI 判断。'
}
