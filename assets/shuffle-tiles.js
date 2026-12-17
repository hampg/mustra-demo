const tileList = document.querySelector('.tiles');

if (tileList) {
    const tiles = Array.from(tileList.children);

    for (let index = tiles.length - 1; index > 0; index -= 1) {
        const other = Math.floor(Math.random() * (index + 1));
        [tiles[index], tiles[other]] = [tiles[other], tiles[index]];
    }

    tileList.append(...tiles);
}
