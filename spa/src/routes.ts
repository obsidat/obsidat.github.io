import Home from './routes/Home.svelte';
import Setup from './routes/Setup.svelte';
import Viewer from './routes/Viewer.svelte';
import NotFound from './routes/NotFound.svelte';

export default {
    '/': Home,
    '/setup': Setup,
    '/f/:actor/:rkey': Viewer,
    '*': NotFound
};
