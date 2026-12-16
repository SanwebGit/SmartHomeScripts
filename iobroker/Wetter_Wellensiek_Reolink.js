const datei = 'wellensiek-wolken.jpg';
function aktualisieren() {
    let offen = true;
    const timeout = setTimeout(() => {
        offen = false;
        delFile('0_userdata.0', datei, () => {});
    }, 25000);
    sendTo('reolink.0', 'send', {action:'snap'}, bild => {
        if (!offen || !bild || !bild.base64 || !bild.base64.startsWith('/9j/')) return;
        clearTimeout(timeout);
        writeFile('0_userdata.0', datei, Buffer.from(bild.base64,'base64'), err => {
            if (err) log('Wolkenbild konnte nicht gespeichert werden', 'warn');
        });
    });
}
aktualisieren();
schedule('* * * * *', aktualisieren);