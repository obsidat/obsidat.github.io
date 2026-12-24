import Home from './routes/Home.svelte';
import Viewer from './routes/Viewer.svelte';
import NotFound from './routes/NotFound.svelte';

export default {
    '/': Home,
    '/f/:actor/:rkey': Viewer,
    '*': NotFound
};
