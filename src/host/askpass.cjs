// OpenSSH runs this helper without a TTY. Only the short-lived owner job
// knows the secret. Neither its argv nor the environment contains it.
const socket = require('node:net').connect(process.env.XIXI_SOCKET)
socket.on('error', () => { process.exitCode = 1 })
socket.on('connect', () => socket.write(JSON.stringify(process.argv[2]) + '\n'))
socket.on('end', () => { if (!socket.bytesRead) process.exitCode = 1 })
socket.pipe(process.stdout)
