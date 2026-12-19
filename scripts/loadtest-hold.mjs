import autocannon from 'autocannon';

const url = process.env.URL ?? 'http://localhost:3000/v1/slots/1/hold';

const result = await autocannon({
    url,
    connections: 50,
    duration: 10,
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ userId: 'load', quantity: 1 }),
});

console.log(autocannon.printResult(result));
console.log(`2xx (seats granted): ${result['2xx']}`);
console.log(`non-2xx (expected 409 once seats run out): ${result.non2xx}`);
console.log(`errors / timeouts: ${result.errors} / ${result.timeouts}`);